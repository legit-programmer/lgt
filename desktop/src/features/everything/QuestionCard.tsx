import { ArrowUp, Check } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { reportError } from "../../store/workspace";

/** A question with suggested answers. Picking one, or typing another, sends an ordinary message. */
export function QuestionCard({ channelId, seq, question, answer }: {
  channelId: string; seq: number; question: { question: string; options: string[] }; answer: string | undefined;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const send = async (value: string) => {
    if (!value.trim() || sending !== null) return;
    setSending(value);
    try {
      await api.sendMessage(channelId, { text: value.trim(), answers_seq: seq });
    } catch (error) {
      reportError(error);
    } finally {
      setSending(null);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(text);
  };
  if (answer !== undefined) {
    return (
      <div className="chat-card chat-card--done">
        <p className="chat-card-title">{question.question}</p>
        <span className="fv-status fv-status--success fv-status--plain"><Check /> You answered: {answer}</span>
      </div>
    );
  }
  return (
    <div className="chat-card" role="group" aria-label={question.question}>
      <p className="chat-card-title">{question.question}</p>
      <div className="chat-options">
        {question.options.map((option) => (
          <button key={option} type="button" className="fv-btn chat-option" disabled={sending !== null} onClick={() => void send(option)}>
            {option}
          </button>
        ))}
      </div>
      <form className="chat-answer" onSubmit={submit}>
        <input className="fv-input" aria-label="Your own answer" placeholder="Or type your own answer" value={text}
          disabled={sending !== null} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="fv-icon-btn" aria-label="Send answer" disabled={sending !== null || !text.trim()}><ArrowUp /></button>
      </form>
    </div>
  );
}
