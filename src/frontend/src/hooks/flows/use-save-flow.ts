import type { ReactFlowJsonObject } from "@xyflow/react";
import { useGetFlow } from "@/controllers/API/queries/flows/use-get-flow";
import { usePatchUpdateFlow } from "@/controllers/API/queries/flows/use-patch-update-flow";
import useAlertStore from "@/stores/alertStore";
import useFlowStore from "@/stores/flowStore";
import useFlowsManagerStore from "@/stores/flowsManagerStore";
import type { AllNodeType, EdgeType, FlowType } from "@/types/flow";
import { customStringify } from "@/utils/reactflowUtils";

// Module-level monotonic sequence: every save call increments this and
// captures its own sequence number. When a save's response arrives, we
// only apply it to client state if it is still the latest. This prevents
// an out-of-order older response from reverting the client to stale data
// when concurrent saves complete in unexpected order (slow network, etc.).
let saveSequence = 0;
const latestSequenceByFlowId = new Map<string, number>();

const useSaveFlow = () => {
  const setFlows = useFlowsManagerStore((state) => state.setFlows);
  const setErrorData = useAlertStore((state) => state.setErrorData);
  const setSaveLoading = useFlowsManagerStore((state) => state.setSaveLoading);

  const { mutate: getFlow } = useGetFlow();
  const { mutate } = usePatchUpdateFlow();

  const saveFlow = async (flow?: FlowType): Promise<void> => {
    const currentFlow = useFlowStore.getState().currentFlow;
    const currentSavedFlow = useFlowsManagerStore.getState().currentFlow;
    const nodes = useFlowStore.getState().nodes;
    const edges = useFlowStore.getState().edges;
    const reactFlowInstance = useFlowStore.getState().reactFlowInstance;

    // Build comparison state from the actual canvas nodes/edges, not from
    // currentFlow.data which can be stale after a save response overwrites it.
    const currentCanvasState = flow || (currentFlow ? {
      ...currentFlow,
      data: {
        ...currentFlow.data,
        nodes,
        edges,
        viewport: reactFlowInstance?.getViewport() ?? currentFlow.data?.viewport ?? {
          zoom: 1,
          x: 0,
          y: 0,
        },
      },
    } : undefined);

    if (
      customStringify(currentCanvasState) !== customStringify(currentSavedFlow)
    ) {
      setSaveLoading(true);

      const flowData = currentFlow?.data;

      return new Promise<void>((resolve, reject) => {
        if (currentFlow) {
          flow = flow || {
            ...currentFlow,
            data: {
              ...flowData,
              nodes,
              edges,
              viewport: reactFlowInstance?.getViewport() ?? {
                zoom: 1,
                x: 0,
                y: 0,
              },
            },
          };
        }

        if (flow) {
          if (!flow?.data) {
            getFlow(
              { id: flow!.id },
              {
                onSuccess: (flowResponse) => {
                  flow!.data = flowResponse.data as ReactFlowJsonObject<
                    AllNodeType,
                    EdgeType
                  >;
                },
              },
            );
          }

          const {
            id,
            name,
            data,
            description,
            folder_id,
            endpoint_name,
            locked,
          } = flow;
          const mySequence = ++saveSequence;
          latestSequenceByFlowId.set(id, mySequence);

          mutate(
            {
              id,
              name,
              data: data!,
              description,
              folder_id,
              endpoint_name,
              locked,
            },
            {
              onSuccess: (updatedFlow) => {
                // Drop out-of-order responses: if a newer save for this
                // flow has started, discard this response to avoid
                // overwriting the newer client state with older data.
                if (latestSequenceByFlowId.get(id) !== mySequence) {
                  resolve();
                  return;
                }
                const flows = useFlowsManagerStore.getState().flows;
                setSaveLoading(false);
                if (flows) {
                  // updates flow in state
                  setFlows(
                    flows.map((flow) => {
                      if (flow.id === updatedFlow.id) {
                        return updatedFlow;
                      }
                      return flow;
                    }),
                  );
                  // Merge server metadata (updated_at, etc.) into
                  // flowStore.currentFlow WITHOUT overwriting the canvas-managed
                  // data (nodes/edges/viewport). Replacing data with the server
                  // response would introduce a race condition: if the user made
                  // changes while the save was in-flight, the response carries
                  // stale data that overwrites the newer canvas state, causing
                  // the next auto-save comparison to incorrectly skip the save.
                  if (useFlowStore.getState().onFlowPage) {
                    const liveFlow = useFlowStore.getState().currentFlow;
                    if (liveFlow) {
                      useFlowStore.setState({
                        currentFlow: {
                          ...updatedFlow,
                          data: liveFlow.data,
                        },
                      });
                    }
                  }
                  resolve();
                } else {
                  setErrorData({
                    title: "Failed to save flow",
                    list: ["Flows variable undefined"],
                  });
                  reject(new Error("Flows variable undefined"));
                }
              },
              onError: (e: any) => {
                // If a newer save has started, the user has already moved
                // past this state. Don't surface a stale error toast for a
                // save the user has effectively superseded.
                if (latestSequenceByFlowId.get(id) !== mySequence) {
                  reject(e);
                  return;
                }
                const detail =
                  e.response?.data?.detail || e.message || "Unknown error";
                setErrorData({
                  title: "Failed to save flow",
                  list: [detail],
                });
                setSaveLoading(false);
                reject(e);
              },
            },
          );
        } else {
          setErrorData({
            title: "Failed to save flow",
            list: ["Flow not found"],
          });
          reject(new Error("Flow not found"));
        }
      });
    }
  };

  return saveFlow;
};

export default useSaveFlow;
