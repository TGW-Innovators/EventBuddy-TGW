import { useCallback, useEffect, useRef, useState } from "react";
import api from "../services/api";
import { createPinRefreshTracker } from "../utils/communityPins";

const empty = {
  messages: [],
  canManagePins: false,
  loading: true,
  error: null,
  pending: [],
};

export function useChannelPins(communityId, channelId, userId) {
  const scope = communityId && channelId
    ? JSON.stringify([communityId, channelId, userId])
    : null;
  const url = scope
    ? `/community/${encodeURIComponent(communityId)}/channel/${encodeURIComponent(channelId)}/messages`
    : null;
  const current = useRef(null);
  const [state, setState] = useState({ ...empty, scope: null });

  const refresh = useCallback(async () => {
    const context = current.current;
    if (!url || !context || context.scope !== scope) return;
    const requestId = context.tracker.begin();
    const isCurrent = () => current.current === context && context.tracker.accepts(requestId);
    setState(prev => ({ ...(prev.scope === scope ? prev : empty), scope, loading: true, error: null }));
    try {
      const { data } = await api.get(`${url}/pinned`, { handleErrorLocally: true });
      if (!data?.success || !Array.isArray(data.messages)) throw new Error("Invalid pin response");
      if (isCurrent()) {
        setState(prev => ({
          ...prev, messages: data.messages, canManagePins: data.canManagePins === true,
          loading: false, error: null,
        }));
      }
    } catch (err) {
      if (isCurrent()) {
        const forbidden = [401, 403, 404].includes(err.response?.status);
        setState(prev => ({
          ...prev, loading: false, canManagePins: false,
          messages: forbidden ? [] : prev.messages,
          error: err.response?.data?.message || "Could not load pinned messages.",
        }));
      }
    }
  }, [scope, url]);

  useEffect(() => {
    if (!scope) return;
    const context = { scope, tracker: createPinRefreshTracker(), pending: new Set() };
    current.current = context;
    setState({ ...empty, scope });
    void refresh();
    return () => {
      context.tracker.cancel();
      if (current.current === context) current.current = null;
    };
  }, [scope, refresh]);

  const clear = useCallback(() => {
    const context = current.current;
    if (context?.scope !== scope) return;
    context.tracker.cancel();
    current.current = null;
    setState({ ...empty, scope, loading: false });
  }, [scope]);

  const setPin = useCallback(async (messageId, isPinned) => {
    const context = current.current;
    if (!url || !context || context.scope !== scope || context.pending.has(messageId)) return;
    context.pending.add(messageId);
    setState(prev => ({ ...prev, pending: [...context.pending] }));
    try {
      const { data } = await api.patch(`${url}/${encodeURIComponent(messageId)}/pin`, { isPinned }, { handleErrorLocally: true });
      if (!data?.success) throw new Error("Pin update failed");
    } finally {
      if (current.current === context) {
        // Refresh even if dispatch failed: the server may have persisted the
        // desired state but the client lost its response.
        await refresh();
        if (current.current === context) {
          context.pending.delete(messageId);
          setState(prev => ({ ...prev, pending: [...context.pending] }));
        }
      }
    }
  }, [scope, url, refresh]);

  return { ...(state.scope === scope ? state : empty), refresh, clear, setPin };
}
