import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { unsubscribe } from "../services/emailPreferences";

const messages = {
  unsubscribed: "You’ve unsubscribed from optional EventBuddy emails.",
  already_unsubscribed: "You’re already unsubscribed from optional EventBuddy emails.",
  invalid: "This unsubscribe link is invalid. Use the link in your latest EventBuddy email.",
  expired: "This unsubscribe link has expired. Use the link in your latest EventBuddy email.",
  error: "We couldn’t save your preference. Please try again.",
};

export default function Unsubscribe() {
  const [params] = useSearchParams();
  const token = params.get("token");
  const [status, setStatus] = useState(token ? "confirm" : "invalid");

  async function confirm(event) {
    event.preventDefault();
    setStatus("pending");
    try {
      setStatus(await unsubscribe(token));
    } catch {
      setStatus("error");
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-dashboard px-4 py-10">
      <section className="glass-card w-full max-w-md space-y-5 p-8 text-center" aria-labelledby="unsubscribe-title">
        <h1 id="unsubscribe-title" className="text-2xl font-bold text-white">Email preferences</h1>
        <p role="status" className="text-slate-200">
          {messages[status] || "Stop receiving optional event emails and announcement emails. You’ll still receive account and security messages."}
        </p>
        {["confirm", "pending", "error"].includes(status) && (
          <form onSubmit={confirm}>
            <button type="submit" disabled={status === "pending"} className="rounded-md bg-white px-4 py-2 font-semibold text-slate-900 disabled:opacity-60">
              {status === "pending" ? "Saving…" : "Unsubscribe"}
            </button>
          </form>
        )}
        <Link to="/" className="inline-block text-slate-300 underline">Back to EventBuddy</Link>
      </section>
    </main>
  );
}
