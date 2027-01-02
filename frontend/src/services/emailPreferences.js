export async function unsubscribe(token) {
  if (!token) return "invalid";
  const response = await fetch("/api/email-preferences/unsubscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    referrerPolicy: "no-referrer",
    body: JSON.stringify({ token }),
  });
  if (response.status === 400) return "invalid";
  if (response.status === 410) return "expired";
  if (!response.ok) throw new Error("Unsubscribe request failed");
  const { status } = await response.json();
  if (status !== "unsubscribed" && status !== "already_unsubscribed") {
    throw new Error("Unexpected unsubscribe response");
  }
  return status;
}
