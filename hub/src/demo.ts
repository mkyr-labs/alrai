import { useState } from "react";

// This preview never sends text to a provider or writes to a calendar.
export const provider = { name: "Codex", status: "Connected · Demo", detail: "Sample replies · No messages sent" };

type Message = {
  from: "me" | "assistant";
  text: string;
  used?: string[];
};

const sample: Message[] = [
  { from: "me", text: "Can you move the shed call to tomorrow morning?" },
  {
    from: "assistant",
    text: "Tomorrow you're free from 09:00 to 11:30. You usually prefer calls after 10:00, so I'd pick 10:00.",
    used: ["Planner · find free time", "Memory · preferences"],
  },
];

const proposal = {
  title: "Call about the shed",
  before: "Mon 15:00",
  date: "Tue, Dec 29",
  times: ["10:00", "09:00", "09:30", "10:30"],
};

export function useDemoChat() {
  const [messages, setMessages] = useState(sample);
  const [pending, setPending] = useState(true);

  function decide(time?: string) {
    setPending(false);
    const text = time
      ? "Demo only. The call would move to " + proposal.date + " at " + time + "."
      : "Cancelled. The call stays at " + proposal.before + ".";
    setMessages(previous => [...previous, { from: "assistant", text }]);
  }

  function send(text: string) {
    setMessages(previous => [...previous,
      { from: "me", text },
      { from: "assistant", text: "This is a preview. Your message stays in this window." },
    ]);
  }

  function start() {
    setMessages([]);
    setPending(false);
  }

  return { messages, pending: pending ? proposal : null, decide, send, start, provider };
}
