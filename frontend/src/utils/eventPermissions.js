/**
 * Mirrors the API rule for event management: admins and the owning organizer.
 * Only controls what the UI shows; the API still authorizes every request.
 */
export function canManageEvent(user, event) {
  if (!user || !event) return false;
  if (user.role === "admin") return true;

  const organizerId = event.organizer?._id ?? event.organizer;
  return (
    user.role === "organizer" &&
    Boolean(organizerId) &&
    String(organizerId) === String(user.id)
  );
}
