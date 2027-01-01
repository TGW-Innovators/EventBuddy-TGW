import React, { useState, useEffect, useLayoutEffect, useRef, useContext } from "react";
import {
  Hash, MessageSquare, Send, Smile, PlusCircle, BarChart2,
  Users, Pin, ChevronRight, ChevronDown, CheckCircle2, Clock, Sparkles,
  Volume2, AlertCircle, Heart, ThumbsUp, Flame, Rocket, PartyPopper, Lightbulb,
  Pencil, Archive, RotateCcw, Lock
} from "lucide-react";
import api from "../../services/api";
import { getPollAvailability } from "../../utils/pollStatus.js";
import { AuthContext } from "../../context/AuthContext";
import { getSocket } from "../../services/socket";
import { toast } from "react-hot-toast";
import {
  DEFAULT_CHAT_PAGE_SIZE,
  mergeInitialMessages,
  mergeLiveMessage,
  applySubmittedMessage,
  prependOlderMessages,
  mergeMessageReaction,
  isNearBottom,
} from "../../utils/communityMessages";
import {
  canManageCommunityChannels,
  canPostInChannel,
  isDefaultChannel,
  slugifyChannelId,
  validateChannelForm,
  partitionChannels,
  resolveActiveChannelId,
  applyChannelsUpdate,
} from "../../utils/communityChannels";

const EMOJI_REACTIONS = ["👍", "🔥", "🚀", "❤️", "🎉", "💡"];

const CommunityChat = ({ eventId, isOrganizer }) => {
  const { user } = useContext(AuthContext);
  const [community, setCommunity] = useState(null);
  const [communityRole, setCommunityRole] = useState(null);
  const [activeChannel, setActiveChannel] = useState("general");
  const [messages, setMessages] = useState([]);
  const [polls, setPolls] = useState([]);
  const [pollClock, setPollClock] = useState(Date.now);
  useEffect(() => {
    const now = Date.now();
    const deadlines = polls.filter(p => getPollAvailability(p, now) === "open" && p.expiresAt)
      .map(p => new Date(p.expiresAt).getTime()).filter(Number.isFinite);
    if (!deadlines.length) return;
    const timer = setTimeout(() => setPollClock(Date.now()), Math.min(2147483647, Math.max(1, Math.min(...deadlines) - now)));
    return () => clearTimeout(timer);
  }, [polls, pollClock]);
  const [inputText, setInputText] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [isSending, setIsSending] = useState(false);
  const [typingUsers, setTypingUsers] = useState(new Set());
  
  // Poll Creator Modal
  const [showPollModal, setShowPollModal] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [isSubmittingPoll, setIsSubmittingPoll] = useState(false);

  // Channel Management State & Modal
  const [showChannelModal, setShowChannelModal] = useState(false);
  const [editingChannel, setEditingChannel] = useState(null);
  const [channelForm, setChannelForm] = useState({
    name: "",
    id: "",
    type: "text",
    description: "",
  });
  const [isSubmittingChannel, setIsSubmittingChannel] = useState(false);
  const [showArchivedChannels, setShowArchivedChannels] = useState(false);

  const socketRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const activeChannelRequestRef = useRef(0);
  const pendingScrollRestoreRef = useRef(null);
  const shouldScrollToBottomRef = useRef(false);

  // Fetch or Auto-create community
  useEffect(() => {
    if (!eventId) return;

    const fetchCommunity = async () => {
      setIsLoading(true);
      setAuthError(null);
      try {
        const res = await api.get(`/community/event/${eventId}`);
        if (res.data?.success) {
          setCommunity(res.data.community);
          if (res.data.currentUserRole) {
            setCommunityRole(res.data.currentUserRole);
          }
          setActiveChannel((prev) =>
            resolveActiveChannelId(res.data.community?.channels, prev)
          );
        }
      } catch (err) {
        console.error("Failed to load community:", err);
        if (err.response?.status === 403) {
          setAuthError(
            err.response?.data?.message ||
              "This community space is reserved for confirmed participants and organizers. Please register for the event to join the conversation."
          );
        } else if (err.response?.status === 401) {
          setAuthError("Please log in to participate in the community discussion.");
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchCommunity();
  }, [eventId]);

  // Socket and Channel setup
  useEffect(() => {
    if (!community?._id || !activeChannel) return;

    const requestId = ++activeChannelRequestRef.current;
    pendingScrollRestoreRef.current = null;
    shouldScrollToBottomRef.current = false;
    setMessages([]);
    setPolls([]);
    setHasMoreMessages(false);
    setNextCursor(null);
    setIsLoadingOlder(false);
    setIsLoadingMessages(true);
    setTypingUsers(new Set());

    const socket = getSocket();
    socketRef.current = socket;

    const joinChannelRoom = () => {
      socket.emit("join_channel", {
        communityId: community._id,
        channelId: activeChannel,
      });
    };
    joinChannelRoom();

    // Fetch latest messages & polls for this channel
    fetchChannelData(community._id, activeChannel, requestId);

    // Socket Event Handlers
    const handleSocketError = (err) => {
      console.warn("[CommunityChat] Socket error:", err?.message);
    };

    const handleAccessRevoked = (data) => {
      if (!data?.eventId || String(data.eventId) === String(eventId)) {
        setMessages([]);
        setPolls([]);
        setHasMoreMessages(false);
        setNextCursor(null);
        setAuthError(
          "Your access to this event community was updated or revoked."
        );
      }
    };

    const handleNewMessage = (msg) => {
      if (
        msg?.channel === activeChannel &&
        (!msg.community || String(msg.community) === String(community._id))
      ) {
        if (
          isNearBottom(messagesContainerRef.current) ||
          msg.sender?._id === user?.id
        ) {
          shouldScrollToBottomRef.current = true;
        }
        setMessages((prev) => mergeLiveMessage(prev, msg));
      }
    };

    const handleReaction = (data) => {
      setMessages((prev) =>
        mergeMessageReaction(prev, data.messageId, data.reactions)
      );
    };

    const handlePollCreated = (poll) => {
      if (poll.channel === activeChannel) {
        setPolls((prev) => [poll, ...prev]);
        toast("📊 New interactive poll created in channel!");
      }
    };

    const handlePollVoted = (poll) => {
      setPolls((prev) => prev.map((p) => (p._id === poll._id ? poll : p)));
    };

    const handleUserTyping = (data) => {
      if (data.channelId === `${community._id}_${activeChannel}` && data.user?._id !== user?.id) {
        setTypingUsers((prev) => new Set(prev).add(data.user?.name || "Someone"));
      }
    };

    const handleUserStopTyping = (data) => {
      if (data.channelId === `${community._id}_${activeChannel}`) {
        setTypingUsers((prev) => {
          const next = new Set(prev);
          next.delete(data.user?.name || "Someone");
          return next;
        });
      }
    };

    const handleChannelsUpdated = (data) => {
      if (
        !data ||
        String(data.communityId) !== String(community._id) ||
        !Array.isArray(data.channels)
      ) {
        return;
      }
      setCommunity((prev) => applyChannelsUpdate(prev, data.channels));
      if (data.currentUserRole) {
        setCommunityRole(data.currentUserRole);
      }
      setActiveChannel((prev) => resolveActiveChannelId(data.channels, prev));
    };

    socket.on("connect", joinChannelRoom);
    socket.on("socket_error", handleSocketError);
    socket.on("access_revoked", handleAccessRevoked);
    socket.on("chat_message", handleNewMessage);
    socket.on("message_reaction", handleReaction);
    socket.on("poll_created", handlePollCreated);
    socket.on("poll_voted", handlePollVoted);
    socket.on("user_typing", handleUserTyping);
    socket.on("user_stop_typing", handleUserStopTyping);
    socket.on("channels_updated", handleChannelsUpdated);

    return () => {
      activeChannelRequestRef.current += 1;
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      socket.emit("leave_channel", {
        communityId: community._id,
        channelId: activeChannel,
      });
      socket.off("connect", joinChannelRoom);
      socket.off("socket_error", handleSocketError);
      socket.off("access_revoked", handleAccessRevoked);
      socket.off("chat_message", handleNewMessage);
      socket.off("message_reaction", handleReaction);
      socket.off("poll_created", handlePollCreated);
      socket.off("poll_voted", handlePollVoted);
      socket.off("user_typing", handleUserTyping);
      socket.off("user_stop_typing", handleUserStopTyping);
      socket.off("channels_updated", handleChannelsUpdated);
    };
  }, [community?._id, activeChannel, eventId, user?.id]);

  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    if (pendingScrollRestoreRef.current && container) {
      const { scrollHeight, scrollTop } = pendingScrollRestoreRef.current;
      pendingScrollRestoreRef.current = null;
      container.scrollTop = container.scrollHeight - scrollHeight + scrollTop;
      return;
    }

    if (shouldScrollToBottomRef.current) {
      shouldScrollToBottomRef.current = false;
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages]);

  const fetchChannelData = async (commId, channelId, requestId) => {
    try {
      const [msgRes, pollRes] = await Promise.allSettled([
        api.get(`/community/${commId}/channel/${channelId}/messages`, {
          params: { limit: DEFAULT_CHAT_PAGE_SIZE },
        }),
        api.get(`/community/${commId}/channel/${channelId}/polls`),
      ]);

      if (activeChannelRequestRef.current !== requestId) {
        return;
      }

      if (msgRes.status === "fulfilled" && msgRes.value.data?.success) {
        const fetchedMessages = msgRes.value.data.messages || [];
        const pagination = msgRes.value.data.pagination || {};
        shouldScrollToBottomRef.current = true;
        setMessages((prev) => mergeInitialMessages(prev, fetchedMessages));
        setHasMoreMessages(Boolean(pagination.hasMore && pagination.nextCursor));
        setNextCursor(pagination.nextCursor || null);
      }
      if (pollRes.status === "fulfilled" && pollRes.value.data?.success) {
        setPolls(pollRes.value.data.polls || []);
      }
    } catch (err) {
      console.error("Failed to load channel messages/polls:", err);
    } finally {
      if (activeChannelRequestRef.current === requestId) {
        setIsLoadingMessages(false);
      }
    }
  };

  const handleLoadOlderMessages = async () => {
    if (
      !community?._id ||
      !activeChannel ||
      !hasMoreMessages ||
      !nextCursor ||
      isLoadingOlder
    ) {
      return;
    }

    const requestId = activeChannelRequestRef.current;
    const channelSnapshot = activeChannel;
    setIsLoadingOlder(true);

    try {
      const res = await api.get(
        `/community/${community._id}/channel/${channelSnapshot}/messages`,
        {
          params: {
            before: nextCursor,
            limit: DEFAULT_CHAT_PAGE_SIZE,
          },
        }
      );

      if (activeChannelRequestRef.current !== requestId) {
        return;
      }

      if (res.data?.success) {
        const olderMessages = res.data.messages || [];
        const pagination = res.data.pagination || {};
        const container = messagesContainerRef.current;
        if (container) {
          pendingScrollRestoreRef.current = {
            scrollHeight: container.scrollHeight,
            scrollTop: container.scrollTop,
          };
        }
        setMessages((prev) => prependOlderMessages(prev, olderMessages));
        setHasMoreMessages(Boolean(pagination.hasMore && pagination.nextCursor));
        setNextCursor(pagination.nextCursor || null);
      }
    } catch (err) {
      console.error("Failed to load older messages:", err);
    } finally {
      if (activeChannelRequestRef.current === requestId) {
        setIsLoadingOlder(false);
      }
    }
  };

  const handleSendMessage = async (e) => {
    e?.preventDefault();
    if (!inputText.trim() || isSending || !community?._id) return;

    const requestId = activeChannelRequestRef.current;
    const targetCommunityId = community._id;
    const targetChannelId = activeChannel;

    setIsSending(true);
    const text = inputText;
    setInputText("");

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }

    // Emit stop typing
    if (socketRef.current) {
      socketRef.current.emit("stop_typing", {
        channelId: `${targetCommunityId}_${targetChannelId}`,
        user: { _id: user?.id, name: user?.name },
      });
    }

    try {
      const res = await api.post(
        `/community/${targetCommunityId}/channel/${targetChannelId}/messages`,
        {
          content: text,
        }
      );

      if (res.data?.success && activeChannelRequestRef.current === requestId) {
        shouldScrollToBottomRef.current = true;
        setMessages((prev) =>
          applySubmittedMessage(prev, {
            submittedMessage: res.data.message,
            requestId,
            currentRequestId: activeChannelRequestRef.current,
            targetCommunityId,
            targetChannelId,
          })
        );
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to send message.");
      if (activeChannelRequestRef.current === requestId) {
        setInputText(text); // restore only if still on the same channel
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleInputChange = (e) => {
    setInputText(e.target.value);

    // Typing emission throttled
    if (socketRef.current && community?._id) {
      socketRef.current.emit("typing", {
        channelId: `${community._id}_${activeChannel}`,
        user: { _id: user?.id, name: user?.name },
      });

      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        typingTimeoutRef.current = null;
        socketRef.current?.emit("stop_typing", {
          channelId: `${community._id}_${activeChannel}`,
          user: { _id: user?.id, name: user?.name },
        });
      }, 2000);
    }
  };

  const handleReact = async (messageId, emoji) => {
    try {
      const res = await api.post(`/community/messages/${messageId}/react`, { emoji });
      if (res.data?.success) {
        setMessages((prev) =>
          mergeMessageReaction(prev, messageId, res.data.reactions)
        );
      }
    } catch (err) {
      toast.error("Reaction failed.");
    }
  };

  const handleVotePoll = async (pollId, optionId) => {
    const poll = polls.find(p => p._id === pollId);
    if (!poll || getPollAvailability(poll) !== "open") return;
    try {
      const res = await api.post(`/community/polls/${pollId}/vote`, { optionId });
      if (res.data?.success) {
        setPolls((prev) => prev.map((p) => (p._id === pollId ? res.data.poll : p)));
        toast.success("Vote recorded!");
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Voting failed.");
    }
  };

  const handleCreatePoll = async (e) => {
    e.preventDefault();
    const validOptions = pollOptions.filter((o) => o.trim().length > 0);
    if (!pollQuestion.trim() || validOptions.length < 2) {
      toast.error("Please provide a question and at least 2 options.");
      return;
    }

    setIsSubmittingPoll(true);
    try {
      const res = await api.post(`/community/${community._id}/channel/${activeChannel}/polls`, {
        question: pollQuestion.trim(),
        options: validOptions,
      });

      if (res.data?.success) {
        toast.success("Poll published to channel!");
        setShowPollModal(false);
        setPollQuestion("");
        setPollOptions(["", ""]);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to create poll.");
    } finally {
      setIsSubmittingPoll(false);
    }
  };

  const openCreateChannelModal = () => {
    setEditingChannel(null);
    setChannelForm({ name: "", id: "", type: "text", description: "" });
    setShowChannelModal(true);
  };

  const openEditChannelModal = (ch) => {
    setEditingChannel(ch);
    setChannelForm({
      name: ch.name || "",
      id: ch.id || "",
      type: ch.type || "text",
      description: ch.description || "",
    });
    setShowChannelModal(true);
  };

  const handleSaveChannel = async (e) => {
    e.preventDefault();
    if (!community?._id || isSubmittingChannel) return;

    const isEdit = Boolean(editingChannel);
    const validation = validateChannelForm(
      { ...channelForm, isEdit },
      community.channels || []
    );
    if (!validation.valid) {
      toast.error(validation.error);
      return;
    }

    setIsSubmittingChannel(true);
    try {
      const res = isEdit
        ? await api.patch(
            `/community/${community._id}/channels/${editingChannel.id}`,
            validation.data
          )
        : await api.post(
            `/community/${community._id}/channels`,
            validation.data
          );

      if (res.data?.success) {
        const nextChannels = res.data.channels || community.channels;
        setCommunity((prev) => applyChannelsUpdate(prev, nextChannels));
        if (!isEdit && res.data.channel?.id) {
          setActiveChannel(res.data.channel.id);
        }
        toast.success(
          isEdit ? "Channel updated!" : `Channel #${res.data.channel?.name} created!`
        );
        setShowChannelModal(false);
        setEditingChannel(null);
      }
    } catch (err) {
      toast.error(
        err.response?.data?.message ||
          (isEdit ? "Failed to update channel." : "Failed to create channel.")
      );
    } finally {
      setIsSubmittingChannel(false);
    }
  };

  const handleArchiveChannel = async (ch, nextArchived = true) => {
    if (!community?._id || !ch?.id) return;
    try {
      const res = await api.patch(
        `/community/${community._id}/channels/${ch.id}/archive`,
        { isArchived: nextArchived }
      );
      if (res.data?.success) {
        const nextChannels = res.data.channels || community.channels;
        setCommunity((prev) => applyChannelsUpdate(prev, nextChannels));
        if (nextArchived) {
          setShowArchivedChannels(true);
        }
        toast.success(
          nextArchived
            ? `Channel #${ch.name} archived (read-only).`
            : `Channel #${ch.name} restored.`
        );
      }
    } catch (err) {
      toast.error(
        err.response?.data?.message || "Failed to update channel archive state."
      );
    }
  };

  const formatTime = (d) => {
    if (!d) return "";
    return new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  if (isLoading) {
    return (
      <div className="glass-card border border-white/10 p-8 rounded-3xl flex items-center justify-center min-h-[300px]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (authError) {
    return (
      <div className="glass-card border border-white/10 p-8 rounded-3xl flex flex-col items-center justify-center text-center space-y-3 min-h-[260px] bg-slate-900/40">
        <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center text-xl">
          🔒
        </div>
        <h4 className="text-sm font-bold text-white uppercase tracking-wider">
          Cohort Community Access Restricted
        </h4>
        <p className="text-xs text-slate-400 max-w-md">
          {authError}
        </p>
      </div>
    );
  }

  const channels = community?.channels || [
    { id: "general", name: "general", type: "text", isDefault: true },
    { id: "announcements", name: "announcements", type: "announcement", isDefault: true },
    { id: "submissions", name: "submissions", type: "text", isDefault: true },
    { id: "results", name: "results", type: "announcement", isDefault: true },
  ];

  const canManage = canManageCommunityChannels({
    userRole: user?.role,
    communityRole,
    isOrganizer,
  });
  const { activeChannels, archivedChannels } = partitionChannels(channels);
  const activeChannelObj =
    channels.find((c) => c.id === activeChannel) || activeChannels[0] || channels[0];
  const isArchivedChannel = Boolean(activeChannelObj?.isArchived);
  const canPost = canPostInChannel(activeChannelObj, canManage);

  return (
    <div className="glass-card border border-primary/30 rounded-3xl overflow-hidden shadow-2xl bg-gradient-to-br from-slate-900/95 via-slate-900/90 to-slate-950 flex flex-col md:flex-row h-[650px] relative">
      
      {/* ==================================================== */}
      {/* CHANNELS SIDEBAR (Left) */}
      {/* ==================================================== */}
      <div className="w-full md:w-64 bg-slate-950/80 border-b md:border-b-0 md:border-r border-white/10 p-4 flex flex-col justify-between shrink-0">
        <div className="space-y-4">
          <div className="flex items-center gap-2 px-2 pb-2 border-b border-white/5">
            <div className="w-8 h-8 rounded-xl bg-primary/20 text-primary flex items-center justify-center font-bold text-sm">
              💬
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-black uppercase tracking-wider text-white truncate">
                {community?.name || "Cohort Community"}
              </h3>
              <span className="text-[10px] text-slate-500 font-mono">
                {community?.members?.length || 1} Members Online
              </span>
            </div>
          </div>

          {/* Channels List */}
          <div className="space-y-1 overflow-y-auto max-h-[380px] pr-0.5">
            <div className="flex items-center justify-between px-2 pb-1">
              <span className="text-[9px] font-extrabold uppercase tracking-widest text-slate-500">
                Channels
              </span>
              {canManage && (
                <button
                  type="button"
                  onClick={openCreateChannelModal}
                  aria-label="Create channel"
                  title="Create channel"
                  className="text-slate-400 hover:text-primary transition-colors p-0.5 rounded"
                >
                  <PlusCircle className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {activeChannels.map((ch) => {
              const isDefault = isDefaultChannel(ch);
              return (
                <div
                  key={ch.id}
                  className={`group flex items-center gap-1 rounded-xl transition-all ${
                    activeChannel === ch.id
                      ? "bg-primary text-white shadow-lg shadow-primary/20"
                      : "text-slate-400 hover:text-white hover:bg-white/5"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveChannel(ch.id)}
                    className="flex-1 min-w-0 flex items-center justify-between px-3 py-2 text-xs font-bold text-left"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Hash className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{ch.name}</span>
                    </span>
                    {ch.type === "announcement" && (
                      <span className="text-[8px] uppercase tracking-wider bg-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded shrink-0 ml-1">
                        Brdcst
                      </span>
                    )}
                  </button>

                  {canManage && !isDefault && (
                    <div className="flex items-center gap-0.5 pr-1.5 opacity-80 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => openEditChannelModal(ch)}
                        aria-label={`Edit channel ${ch.name}`}
                        title="Edit channel"
                        className="p-1 rounded hover:bg-white/15 transition-colors"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleArchiveChannel(ch, true)}
                        aria-label={`Archive channel ${ch.name}`}
                        title="Archive channel"
                        className="p-1 rounded hover:bg-white/15 transition-colors"
                      >
                        <Archive className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Archived Channels */}
            {archivedChannels.length > 0 && (
              <div className="pt-3 mt-2 border-t border-white/5 space-y-1">
                <button
                  type="button"
                  onClick={() => setShowArchivedChannels((prev) => !prev)}
                  className="w-full flex items-center justify-between px-2 py-1 text-[9px] font-extrabold uppercase tracking-widest text-slate-500 hover:text-slate-300 transition-colors"
                >
                  <span>Archived ({archivedChannels.length})</span>
                  {showArchivedChannels ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>

                {showArchivedChannels &&
                  archivedChannels.map((ch) => (
                    <div
                      key={ch.id}
                      className={`group flex items-center gap-1 rounded-xl transition-all ${
                        activeChannel === ch.id
                          ? "bg-slate-800 text-slate-200 border border-white/15"
                          : "text-slate-500 hover:text-slate-300 hover:bg-white/5"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveChannel(ch.id)}
                        className="flex-1 min-w-0 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-left"
                      >
                        <Archive className="h-3 w-3 shrink-0" />
                        <span className="truncate">{ch.name}</span>
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleArchiveChannel(ch, false)}
                          aria-label={`Restore channel ${ch.name}`}
                          title="Restore channel"
                          className="p-1.5 mr-1 rounded hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>

        {/* Sidebar Footer: Create Poll button */}
        <div className="pt-3 border-t border-white/5">
          <button
            type="button"
            disabled={!canPost}
            onClick={() => setShowPollModal(true)}
            className="w-full py-2 px-3 rounded-xl bg-secondary/15 hover:bg-secondary/25 border border-secondary/30 text-secondary text-xs font-bold flex items-center justify-center gap-2 transition-all shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <BarChart2 className="h-4 w-4" />
            <span>Create Live Poll</span>
          </button>
        </div>
      </div>

      {/* ==================================================== */}
      {/* CHAT MAIN FEED (Right) */}
      {/* ==================================================== */}
      <div className="flex-1 flex flex-col justify-between bg-slate-900/40 min-w-0">
        
        {/* Channel Header Bar */}
        <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between bg-slate-950/40">
          <div className="flex items-center gap-2 min-w-0">
            {isArchivedChannel ? (
              <Archive className="h-4 w-4 text-amber-400 shrink-0" />
            ) : (
              <Hash className="h-4 w-4 text-primary shrink-0" />
            )}
            <h4 className="text-sm font-extrabold text-white capitalize truncate">
              {activeChannelObj?.name || activeChannel}
            </h4>
            {activeChannelObj?.type === "announcement" && (
              <span className="text-[9px] uppercase tracking-wider bg-amber-500/20 text-amber-400 px-2 py-0.5 rounded-full font-bold shrink-0">
                Announcement
              </span>
            )}
            {isArchivedChannel && (
              <span className="text-[9px] uppercase tracking-wider bg-slate-700/60 text-slate-300 px-2 py-0.5 rounded-full font-bold shrink-0">
                Archived
              </span>
            )}
            <span className="text-xs text-slate-500">|</span>
            <p className="text-[11px] text-slate-400 truncate max-w-sm hidden sm:inline">
              {activeChannelObj?.description || "Live chat & collaboration"}
            </p>
          </div>
        </div>

        {/* Messages & Polls Stream Area */}
        <div
          ref={messagesContainerRef}
          className="flex-1 p-4 sm:p-6 overflow-y-auto space-y-4"
        >
          
          {/* Active Polls in this Channel */}
          {polls.length > 0 && (
            <div className="space-y-3">
              {polls.map((poll) => {
                const availability = getPollAvailability(poll);
                const totalVotes = poll.options.reduce((acc, o) => acc + o.votes.length, 0);
                const hasVoted = poll.options.some((o) => o.votes.includes(user?.id));

                return (
                  <div key={poll._id} className="glass-card border border-secondary/40 p-4 rounded-2xl bg-slate-950/70 space-y-3 shadow-lg">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-sm">📊</span>
                        <h5 className="text-xs font-extrabold text-white">{poll.question}</h5>
                        {availability !== "open" && <span className="text-xs text-slate-400">{availability === "expired" ? "Expired" : "Closed"}</span>}
                      </div>
                      <span className="text-[10px] text-slate-500 font-mono">
                        {totalVotes} total votes
                      </span>
                    </div>

                    {/* Poll Options with Percentage Bars */}
                    <div className="space-y-2">
                      {poll.options.map((opt) => {
                        const optVotes = opt.votes.length;
                        const percent = totalVotes > 0 ? Math.round((optVotes / totalVotes) * 100) : 0;
                        const isSelected = opt.votes.includes(user?.id);

                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={availability !== "open" || isArchivedChannel}
                            onClick={() => handleVotePoll(poll._id, opt.id)}
                            className={`w-full relative overflow-hidden rounded-xl border p-2.5 text-left transition-all group disabled:cursor-not-allowed ${
                              isSelected
                                ? "border-secondary bg-secondary/15"
                                : "border-white/10 bg-slate-900/60 hover:border-white/25"
                            }`}
                          >
                            {/* Background percentage fill */}
                            <div
                              className="absolute left-0 top-0 bottom-0 bg-secondary/20 transition-all duration-500 rounded-l-xl"
                              style={{ width: `${percent}%` }}
                            />

                            <div className="relative z-10 flex items-center justify-between text-xs">
                              <span className="font-semibold text-white group-hover:text-secondary transition-colors">
                                {isSelected && "✓ "}
                                {opt.text}
                              </span>
                              <span className="text-[10px] font-black text-slate-400 font-mono">
                                {percent}% ({optVotes})
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Empty / Loading / Messages State */}
          {isLoadingMessages && messages.length === 0 ? (
            <div className="flex items-center justify-center py-20">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : messages.length === 0 && polls.length === 0 ? (
            <div className="text-center py-20">
              <MessageSquare className="h-10 w-10 text-slate-600 mx-auto mb-2 opacity-60" />
              <p className="text-xs font-bold text-slate-400">No messages in #{activeChannel} yet.</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Start the conversation or create a poll!</p>
            </div>
          ) : (
            <>
              {hasMoreMessages && (
                <div className="flex justify-center pb-2">
                  <button
                    type="button"
                    onClick={handleLoadOlderMessages}
                    disabled={isLoadingOlder}
                    className="px-3.5 py-1.5 rounded-full text-[11px] font-bold bg-slate-950/80 border border-white/10 text-slate-300 hover:text-white hover:border-primary/40 disabled:opacity-50 transition-all"
                  >
                    {isLoadingOlder ? "Loading older messages..." : "Load older messages"}
                  </button>
                </div>
              )}
              {messages.map((msg) => {
              const isSelf = msg.sender?._id === user?.id;

              return (
                <div
                  key={msg._id}
                  className={`flex items-start gap-3 group animate-in fade-in duration-200 ${
                    isSelf ? "flex-row-reverse" : ""
                  }`}
                >
                  {/* Sender Avatar */}
                  <div className="w-8 h-8 rounded-xl bg-slate-800 border border-white/10 flex items-center justify-center shrink-0 overflow-hidden text-xs font-bold text-primary">
                    {msg.sender?.avatar ? (
                      <img src={msg.sender.avatar} alt={msg.sender?.name} className="w-full h-full object-cover" />
                    ) : (
                      msg.sender?.name?.slice(0, 2).toUpperCase() || "EB"
                    )}
                  </div>

                  {/* Message Bubble */}
                  <div className={`space-y-1.5 max-w-[80%] ${isSelf ? "items-end text-right" : ""}`}>
                    <div className="flex items-center gap-2 text-[10px]">
                      <span className="font-bold text-slate-300">{msg.sender?.name || "Participant"}</span>
                      {msg.sender?.role === "organizer" && (
                        <span className="text-[8px] uppercase font-extrabold px-1.5 py-0.2 rounded bg-primary/20 text-primary border border-primary/30">
                          Host
                        </span>
                      )}
                      <span className="text-slate-500 font-mono">{formatTime(msg.createdAt)}</span>
                    </div>

                    <div
                      className={`p-3 rounded-2xl text-xs leading-relaxed inline-block text-left shadow-md ${
                        isSelf
                          ? "bg-primary text-white rounded-tr-none"
                          : "bg-slate-800/80 border border-white/10 text-slate-200 rounded-tl-none"
                      }`}
                    >
                      {msg.content}
                    </div>

                    {/* Reactions Tray */}
                    <div className={`flex items-center gap-1 flex-wrap ${isSelf ? "justify-end" : "justify-start"}`}>
                      {msg.reactions?.map((r, rIdx) => (
                        <button
                          key={rIdx}
                          disabled={isArchivedChannel}
                          onClick={() => handleReact(msg._id, r.emoji)}
                          className={`px-2 py-0.5 rounded-full text-[10px] flex items-center gap-1 border transition-all disabled:cursor-not-allowed ${
                            r.users?.includes(user?.id)
                              ? "bg-primary/20 border-primary text-primary"
                              : "bg-slate-900 border-white/10 text-slate-400 hover:text-white"
                          }`}
                        >
                          <span>{r.emoji}</span>
                          <span className="font-mono">{r.users?.length}</span>
                        </button>
                      ))}

                      {/* Add Reaction Quick Triggers */}
                      {!isArchivedChannel && (
                        <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5 bg-slate-950/80 border border-white/10 rounded-full px-1.5 py-0.5">
                          {EMOJI_REACTIONS.map((emoji) => (
                            <button
                              key={emoji}
                              onClick={() => handleReact(msg._id, emoji)}
                              className="hover:scale-125 transition-transform p-0.5 text-xs"
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            </>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Typing Indicators */}
        {typingUsers.size > 0 && (
          <div className="px-5 py-1 text-[10px] text-slate-400 italic flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-secondary animate-ping" />
            <span>{Array.from(typingUsers).join(", ")} is typing...</span>
          </div>
        )}

        {/* Input Bar / Read-Only Notice */}
        {isArchivedChannel ? (
          <div className="p-3.5 border-t border-white/10 bg-slate-950/60 flex items-center justify-center gap-2 text-xs text-slate-400">
            <Archive className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              This channel is archived. Historical messages and polls remain accessible in read-only mode.
            </span>
          </div>
        ) : !canPost ? (
          <div className="p-3.5 border-t border-white/10 bg-slate-950/60 flex items-center justify-center gap-2 text-xs text-amber-300/90">
            <Lock className="h-4 w-4 shrink-0" />
            <span>
              Only organizers and moderators can post in announcement channels.
            </span>
          </div>
        ) : (
          <form onSubmit={handleSendMessage} className="p-3.5 border-t border-white/10 bg-slate-950/60 flex items-center gap-2">
            <input
              type="text"
              value={inputText}
              onChange={handleInputChange}
              placeholder={`Message #${activeChannelObj?.name || activeChannel}...`}
              className="flex-1 bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-primary"
            />

            <button
              type="submit"
              disabled={!inputText.trim() || isSending}
              className="btn-primary p-2.5 rounded-xl disabled:opacity-40 transition-all flex items-center justify-center"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        )}

      </div>

      {/* ==================================================== */}
      {/* CHANNEL CREATE / EDIT MODAL */}
      {/* ==================================================== */}
      {showChannelModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
          <div className="glass-card border border-primary/30 p-6 rounded-2xl max-w-md w-full bg-slate-900 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <Hash className="h-4 w-4 text-primary" />
                <span>{editingChannel ? "Edit Channel" : "Create Channel"}</span>
              </h4>
              <button
                type="button"
                onClick={() => setShowChannelModal(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveChannel} className="space-y-3">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400">
                  Channel Name
                </label>
                <input
                  type="text"
                  required
                  maxLength={50}
                  value={channelForm.name}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setChannelForm((prev) => ({
                      ...prev,
                      name: nextName,
                      ...(editingChannel ? {} : { id: slugifyChannelId(nextName) }),
                    }));
                  }}
                  placeholder="e.g. Mentor Office Hours"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                />
              </div>

              {!editingChannel && (
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-400">
                    Channel ID (Slug)
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={channelForm.id}
                    onChange={(e) =>
                      setChannelForm((prev) => ({ ...prev, id: e.target.value }))
                    }
                    placeholder="e.g. mentor-office-hours"
                    className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono"
                  />
                </div>
              )}

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400">
                  Channel Type
                </label>
                <select
                  value={channelForm.type}
                  onChange={(e) =>
                    setChannelForm((prev) => ({ ...prev, type: e.target.value }))
                  }
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                >
                  <option value="text">Text (All members can post)</option>
                  <option value="announcement">
                    Announcement (Organizers & moderators only)
                  </option>
                </select>
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400">
                  Description
                </label>
                <textarea
                  rows={2}
                  maxLength={200}
                  value={channelForm.description}
                  onChange={(e) =>
                    setChannelForm((prev) => ({
                      ...prev,
                      description: e.target.value,
                    }))
                  }
                  placeholder="What is this channel for?"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white resize-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowChannelModal(false)}
                  className="px-3 py-1.5 rounded-xl border border-white/10 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingChannel}
                  className="btn-primary px-4 py-1.5 text-xs font-bold"
                >
                  {isSubmittingChannel
                    ? "Saving..."
                    : editingChannel
                    ? "Save Changes"
                    : "Create Channel"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================== */}
      {/* POLL CREATOR MODAL */}
      {/* ==================================================== */}
      {showPollModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
          <div className="glass-card border border-secondary/30 p-6 rounded-2xl max-w-md w-full bg-slate-900 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <BarChart2 className="h-4 w-4 text-secondary" />
                <span>Create Interactive Poll</span>
              </h4>
              <button onClick={() => setShowPollModal(false)} className="text-slate-400 hover:text-white">
                ✕
              </button>
            </div>

            <form onSubmit={handleCreatePoll} className="space-y-3">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400">Question</label>
                <input
                  type="text"
                  required
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  placeholder="e.g. Which track are you most excited about?"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-bold uppercase text-slate-400">Options</label>
                {pollOptions.map((opt, idx) => (
                  <input
                    key={idx}
                    type="text"
                    required
                    value={opt}
                    onChange={(e) => {
                      const copy = [...pollOptions];
                      copy[idx] = e.target.value;
                      setPollOptions(copy);
                    }}
                    placeholder={`Option ${idx + 1}`}
                    className="w-full bg-slate-950 border border-white/10 rounded-xl p-2 text-xs text-white"
                  />
                ))}

                {pollOptions.length < 5 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions([...pollOptions, ""])}
                    className="text-[11px] font-bold text-secondary hover:underline"
                  >
                    + Add Option
                  </button>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPollModal(false)}
                  className="px-3 py-1.5 rounded-xl border border-white/10 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPoll}
                  className="btn-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1"
                >
                  <BarChart2 className="h-3.5 w-3.5" />
                  <span>{isSubmittingPoll ? "Publishing..." : "Publish Poll"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};

export default CommunityChat;
