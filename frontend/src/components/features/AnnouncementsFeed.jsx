import React, { useState, useEffect, useCallback, useRef, useContext } from 'react';
import api from '../../services/api';
import toast from 'react-hot-toast';
import AuthContext from '../../context/AuthContext';
import {
  DEFAULT_ANNOUNCEMENT_FORM,
  applyAnnouncementDelete,
  applyAnnouncementUpdate,
  canEditAnnouncement,
  getAnnouncementEditValues,
  getAnnouncementMutationErrorMessage,
  mergeLiveAnnouncement,
  mergeFetchedAnnouncements,
  subscribeToEventAnnouncements,
  subscribeToEventAnnouncementChanges,
  validateAnnouncementForm,
} from '../../utils/announcementFeed';

const AnnouncementsFeed = ({ eventId, isOrganizer, socket, currentUser }) => {
  const authContext = useContext(AuthContext);
  const activeUser = currentUser !== undefined ? currentUser : authContext?.user ?? null;
  const canPost = Boolean(isOrganizer || activeUser?.role === 'admin');

  const [announcements, setAnnouncements] = useState([]);
  const [loading, setLoading] = useState(true);
  // Live announcements received while a REST fetch is in flight (null when idle)
  const liveArrivalsRef = useRef(null);

  // Form state (shared by create and edit modes)
  const [title, setTitle] = useState(DEFAULT_ANNOUNCEMENT_FORM.title);
  const [body, setBody] = useState(DEFAULT_ANNOUNCEMENT_FORM.body);
  const [priority, setPriority] = useState(DEFAULT_ANNOUNCEMENT_FORM.priority);
  const [visibleTo, setVisibleTo] = useState(DEFAULT_ANNOUNCEMENT_FORM.visibleTo);
  const [isPinned, setIsPinned] = useState(DEFAULT_ANNOUNCEMENT_FORM.isPinned);
  const [sendEmail, setSendEmail] = useState(DEFAULT_ANNOUNCEMENT_FORM.sendEmail);
  const [editingId, setEditingId] = useState(null);
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const editingIdRef = useRef(null);
  editingIdRef.current = editingId;

  const resetForm = useCallback(() => {
    setTitle(DEFAULT_ANNOUNCEMENT_FORM.title);
    setBody(DEFAULT_ANNOUNCEMENT_FORM.body);
    setPriority(DEFAULT_ANNOUNCEMENT_FORM.priority);
    setVisibleTo(DEFAULT_ANNOUNCEMENT_FORM.visibleTo);
    setIsPinned(DEFAULT_ANNOUNCEMENT_FORM.isPinned);
    setSendEmail(DEFAULT_ANNOUNCEMENT_FORM.sendEmail);
    setEditingId(null);
    setFormError(null);
  }, []);

  const startEditing = useCallback((announcement) => {
    const values = getAnnouncementEditValues(announcement);
    setTitle(values.title);
    setBody(values.body);
    setPriority(values.priority);
    setVisibleTo(values.visibleTo);
    setIsPinned(values.isPinned);
    setSendEmail(false);
    setEditingId(String(announcement._id));
    setFormError(null);
  }, []);

  const fetchAnnouncements = useCallback(async () => {
    if (!eventId || eventId === 'undefined') {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      liveArrivalsRef.current = [];
      const { data } = await api.get(`/announcements/event/${eventId}`);
      const fetched = data.announcements || (Array.isArray(data) ? data : []);
      setAnnouncements(mergeFetchedAnnouncements(fetched, liveArrivalsRef.current));
    } catch (error) {
      console.error('Error fetching announcements:', error);
      toast.error('Failed to load announcements');
    } finally {
      liveArrivalsRef.current = null;
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    fetchAnnouncements();
  }, [fetchAnnouncements]);

  // Add announcements published from other sessions in real time.
  // The server only delivers announcements for audiences this user may see.
  useEffect(() => {
    return subscribeToEventAnnouncements(socket, eventId, (announcement) => {
      if (liveArrivalsRef.current) {
        liveArrivalsRef.current.push(announcement);
      }
      setAnnouncements((current) => mergeLiveAnnouncement(current, announcement));
    });
  }, [socket, eventId]);

  useEffect(() => {
    return subscribeToEventAnnouncementChanges(socket, eventId, {
      onUpdated: (announcement) => {
        setAnnouncements((current) => applyAnnouncementUpdate(current, announcement));
      },
      onDeleted: (payload) => {
        setAnnouncements((current) => applyAnnouncementDelete(current, payload));
        const deletedId = payload && typeof payload === 'object' ? payload._id : payload;
        if (editingIdRef.current && deletedId != null && String(deletedId) === editingIdRef.current) {
          resetForm();
        }
      },
    });
  }, [socket, eventId, resetForm]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateAnnouncementForm({
      title,
      body,
      priority,
      visibleTo,
      isPinned,
    });
    if (!validation.valid) {
      setFormError(validation.error);
      toast.error(validation.error);
      return;
    }

    if (editingId) {
      setSubmitting(true);
      try {
        const { data } = await api.put(`/announcements/${editingId}`, validation.payload);
        const saved = data?.announcement || (data && data._id ? data : null);
        if (saved) {
          setAnnouncements((current) => applyAnnouncementUpdate(current, saved));
        } else {
          fetchAnnouncements();
        }
        toast.success('Announcement updated successfully');
        resetForm();
      } catch (error) {
        console.error('Error updating announcement:', error);
        const message = getAnnouncementMutationErrorMessage(
          error,
          'Failed to update announcement'
        );
        setFormError(message);
        toast.error(message);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!eventId || eventId === 'undefined') {
      toast.error('Invalid event ID');
      return;
    }

    setSubmitting(true);
    try {
      await api.post(`/announcements/event/${eventId}`, {
        ...validation.payload,
        sendEmail,
      });

      toast.success('Announcement posted successfully');
      resetForm();

      // Refresh list
      fetchAnnouncements();
    } catch (error) {
      console.error('Error posting announcement:', error);
      const message = getAnnouncementMutationErrorMessage(
        error,
        'Failed to post announcement'
      );
      setFormError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Are you sure you want to delete this announcement?')) return;

    try {
      await api.delete(`/announcements/${id}`);
      if (editingIdRef.current && String(id) === editingIdRef.current) {
        resetForm();
      }
      toast.success('Announcement deleted');
      fetchAnnouncements();
    } catch (error) {
      console.error('Error deleting announcement:', error);
      toast.error(
        getAnnouncementMutationErrorMessage(error, 'Failed to delete announcement')
      );
    }
  };

  const getPriorityColor = (level) => {
    switch (level) {
      case 'urgent': return 'bg-red-500/20 text-red-400 border-red-500/30';
      case 'important': return 'bg-amber-500/20 text-amber-400 border-amber-500/30';
      default: return 'bg-slate-500/20 text-slate-300 border-slate-500/30';
    }
  };

  const isEditing = Boolean(editingId);

  return (
    <div className="space-y-6">
      {/* Organizer / Admin Form */}
      {canPost && (
        <div className="glass-card p-6 rounded-xl border border-white/10 bg-dashboard">
          <h3 className="text-xl font-bold text-white mb-4">
            {isEditing ? 'Edit Announcement' : 'Post Announcement'}
          </h3>
          <form onSubmit={handleSubmit} className="space-y-4">
            {formError && (
              <p
                role="alert"
                className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2"
              >
                {formError}
              </p>
            )}

            <div>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Announcement Title"
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-4 py-2 text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write your message here..."
                rows="3"
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-4 py-2 text-white focus:outline-none focus:border-indigo-500 resize-none"
              ></textarea>
            </div>

            <div className="flex flex-wrap gap-4 items-center justify-between">
              <div className="flex items-center gap-4">
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-300 text-sm focus:outline-none focus:border-indigo-500"
                  title="Priority Level"
                >
                  <option value="normal">Normal Priority</option>
                  <option value="important">Important</option>
                  <option value="urgent">Urgent</option>
                </select>

                <select
                  value={visibleTo}
                  onChange={(e) => setVisibleTo(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-300 text-sm focus:outline-none focus:border-indigo-500"
                  title="Target Audience"
                >
                  <option value="all">Audience: Everyone (Public)</option>
                  <option value="registered">Audience: Registered Attendees</option>
                  <option value="shortlisted">Audience: Shortlisted Finalists</option>
                </select>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isPinned}
                    onChange={(e) => setIsPinned(e.target.checked)}
                    className="rounded border-slate-700 text-indigo-500 focus:ring-indigo-500/20 bg-slate-900"
                  />
                  <span className="text-sm text-slate-400">Pin to top</span>
                </label>

                {!isEditing && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sendEmail}
                      onChange={(e) => setSendEmail(e.target.checked)}
                      className="rounded border-slate-700 text-indigo-500 focus:ring-indigo-500/20 bg-slate-900"
                    />
                    <span className="text-sm text-slate-400">Email attendees</span>
                  </label>
                )}
              </div>

              <div className="flex items-center gap-2">
                {isEditing && (
                  <button
                    type="button"
                    onClick={resetForm}
                    disabled={submitting}
                    className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 rounded-lg font-medium transition-colors disabled:opacity-50 text-sm border border-slate-700"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary bg-indigo-600 hover:bg-indigo-700 text-white px-6 py-2 rounded-lg font-medium transition-colors disabled:opacity-50 text-sm"
                >
                  {submitting
                    ? isEditing
                      ? 'Saving...'
                      : 'Posting...'
                    : isEditing
                      ? 'Save Changes'
                      : 'Post Announcement'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Announcements List */}
      <div className="space-y-4">
        {loading ? (
          <div className="text-center py-8 text-slate-400">Loading announcements...</div>
        ) : announcements.length === 0 ? (
          <div className="glass-card p-8 rounded-xl border border-white/5 text-center">
            <p className="text-slate-400">No announcements yet.</p>
          </div>
        ) : (
          announcements.map((announcement) => {
            const canModify = canEditAnnouncement(announcement, {
              isOrganizer: canPost,
              currentUser: activeUser,
            });
            const isBeingEdited = editingId === String(announcement._id);

            return (
              <div
                key={announcement._id}
                className={`glass-card p-5 rounded-xl border ${
                  announcement.isPinned
                    ? 'border-indigo-500/30 bg-indigo-900/10'
                    : 'border-white/5 bg-dashboard'
                }${isBeingEdited ? ' ring-1 ring-indigo-500/60' : ''}`}
              >
                <div className="flex justify-between items-start mb-2">
                  <div className="flex items-center gap-3">
                    <h4 className="text-lg font-semibold text-white">{announcement.title}</h4>

                    <div className="flex gap-2">
                      {announcement.isPinned && (
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 flex items-center gap-1">
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M12.5 7.5A2.5 2.5 0 0010 5a2.5 2.5 0 00-2.5 2.5v4.25L6 13.5v1h8v-1l-1.5-1.75V7.5z" clipRule="evenodd" />
                          </svg>
                          Pinned
                        </span>
                      )}

                      {announcement.visibleTo === "shortlisted" && (
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          Shortlisted
                        </span>
                      )}
                      {announcement.visibleTo === "registered" && (
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-blue-500/20 text-blue-300 border border-blue-500/30">
                          Registered
                        </span>
                      )}

                      <span className={`px-2 py-0.5 rounded text-xs font-medium border capitalize ${getPriorityColor(announcement.priority)}`}>
                        {announcement.priority}
                      </span>
                    </div>
                  </div>

                  {canModify && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEditing(announcement)}
                        className="text-slate-500 hover:text-indigo-400 transition-colors p-1"
                        title="Edit announcement"
                        aria-label="Edit announcement"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(announcement._id)}
                        className="text-slate-500 hover:text-red-400 transition-colors p-1"
                        title="Delete announcement"
                        aria-label="Delete announcement"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  )}
                </div>

                <p className="text-slate-300 text-sm whitespace-pre-wrap mb-3">
                  {announcement.body}
                </p>

                <div className="flex items-center text-xs text-slate-500 gap-2">
                  <span>By {announcement.author?.name || 'Organizer'}</span>
                  <span>&bull;</span>
                  <span>{new Date(announcement.createdAt).toLocaleString()}</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default AnnouncementsFeed;
