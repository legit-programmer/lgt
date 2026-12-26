import { Blocks, Check, CircleAlert, Clock, ExternalLink } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError } from "../../api/client";
import type { ConnectionService, ConnectionsState } from "../../api/types";
import gmail from "../../assets/apps/gmail.svg";
import googleDrive from "../../assets/apps/google-drive.svg";
import oneDrive from "../../assets/apps/onedrive.svg";
import outlook from "../../assets/apps/outlook.svg";
import { openExternal } from "../../lib/external";
import { useWorkspace } from "../../store/workspace";
import "./AppsSettings.css";

const DASHBOARD = "https://dashboard.composio.dev";

/** Bundled, so the page asks no other site for them. Sources: assets/apps/README.md. */
const LOGOS: Record<string, string> = { gmail, googledrive: googleDrive, outlook, one_drive: oneDrive };

const STATUS: Record<ConnectionService["status"], { text: string; tone: string; glyph: ReactNode } | null> = {
  connected: { text: "Connected", tone: "fv-chip--success", glyph: <Check aria-hidden="true" /> },
  waiting: { text: "Waiting for you", tone: "fv-chip--accent", glyph: <Clock aria-hidden="true" /> },
  expired: { text: "Sign in again", tone: "fv-chip--failed", glyph: <CircleAlert aria-hidden="true" /> },
  disconnected: null,
};

/** Settings → Connected apps: services connected once, through the person's own Composio key, for every agent. */
export function AppsSettings({ localAdmin }: { localAdmin: boolean }) {
  const state = useWorkspace((s) => s.connections);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);

  // Someone may have ended a connection at the service itself, so ask again whenever this opens.
  useEffect(() => {
    let current = true;
    void api.connections(true).then(
      (connections) => { if (current) useWorkspace.setState({ connections }); },
      (failure) => {
        if (!current) return;
        if (failure instanceof ApiError && failure.status === 404) setOutdated(true);
        else setError(failure instanceof Error ? failure.message : "Could not load your connected apps.");
      },
    );
    return () => { current = false; };
  }, []);

  const save = async (action: () => Promise<ConnectionsState>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      useWorkspace.setState({ connections: await action() });
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save this change.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (outdated) return <p className="fv-hint" role="alert">This backend is older than the app. Quit Lgt and start it again to connect apps.</p>;
  if (!state) return error ? <p className="fv-error-text" role="alert">{error}</p> : <p className="fv-meta" role="status">Loading…</p>;

  const problem = error ?? state.error;
  return (
    <>
      <p className="settings-lede">
        Connect an app once, and your Claude Code and Codex agents can all use it. Composio handles the sign-ins and
        passes the calls on, through your own free Composio account.
      </p>
      {problem ? <p className="fv-error-text" role="alert">{problem}</p> : null}
      {state.configured ? (
        <section className="settings-group" aria-labelledby="settings-apps">
          <h3 className="fv-label" id="settings-apps">Apps</h3>
          <ul className="apps-list">
            {state.services.map((service) => <ServiceRow key={service.id} service={service} busy={busy} save={save} />)}
          </ul>
          <p className="fv-hint">
            Agents work without asking first. With <strong>Read and change</strong>, they can also send mail and edit or
            delete files. Mail and files can hold text written to trick an agent, so read only is the safer choice.
          </p>
          <p className="fv-hint">Gemini agents, custom agents and agents limited to chosen tools can't use these apps.</p>
        </section>
      ) : null}
      <KeySection state={state} busy={busy} save={save} localAdmin={localAdmin} />
    </>
  );
}

type Save = (action: () => Promise<ConnectionsState>) => Promise<boolean>;

function ServiceRow({ service, busy, save }: { service: ConnectionService; busy: boolean; save: Save }) {
  const [signIn, setSignIn] = useState<string | null>(null);
  const { id, name, status, access } = service;
  const chip = STATUS[status];
  const active = status === "connected" || status === "waiting";
  const connect = () => save(async () => {
    const { url, connections } = await api.connectService(id);
    setSignIn(url);
    // The link below stays for a browser that blocks this.
    await openExternal(url).catch(() => undefined);
    return connections;
  });
  return (
    <li className="app-row">
      {LOGOS[id] ? <img className="app-logo" src={LOGOS[id]} alt="" /> : <Blocks className="app-logo" aria-hidden="true" />}
      <div className="app-text">
        <span className="app-name">{name}{chip ? <span className={`fv-chip ${chip.tone}`}>{chip.glyph}{chip.text}</span> : null}</span>
        <span className="fv-hint">
          {status === "waiting" ? "Finish signing in on the page that opened in your browser." : service.description}
        </span>
        {status === "waiting" && signIn ? (
          <a className="app-link" href={signIn} target="_blank" rel="noreferrer noopener">Open the sign-in page <ExternalLink aria-hidden="true" /></a>
        ) : null}
      </div>
      {active ? (
        <button type="button" className="fv-btn fv-btn--ghost" disabled={busy}
          aria-label={status === "waiting" ? `Cancel connecting ${name}` : `Disconnect ${name}`}
          onClick={() => void save(() => api.disconnectService(id))}>{status === "waiting" ? "Cancel" : "Disconnect"}</button>
      ) : (
        <button type="button" className="fv-btn" disabled={busy} aria-label={`Connect ${name}`}
          onClick={() => void connect()}>Connect</button>
      )}
      {status === "connected" ? (
        <div className="fv-segmented app-access" role="group" aria-label={`What agents can do in ${name}`}>
          {(["read", "full"] as const).map((option) => (
            <button key={option} type="button" aria-pressed={access === option} disabled={busy}
              onClick={() => { if (access !== option) void save(() => api.setServiceAccess(id, option)); }}>
              {option === "read" ? "Read only" : "Read and change"}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function KeySection({ state, busy, save, localAdmin }: { state: ConnectionsState; busy: boolean; save: Save; localAdmin: boolean }) {
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await save(() => api.setConnectionKey(key.trim()))) {
      setKey("");
      setReplacing(false);
    }
  };
  const form = !state.configured || replacing;
  return (
    <section className="settings-group apps-key" aria-labelledby="settings-apps-key">
      <h3 className="fv-label" id="settings-apps-key">Your Composio key</h3>
      {state.configured ? (
        <p className="fv-hint">
          {state.key_storage === "keychain" ? "Saved in this computer's credential store." : "Saved in a private file in this workspace's data folder."}
          {" "}Lgt never puts it in a prompt, a message or a log. Agents have full access to this computer, though, so one that went looking could still find it.
        </p>
      ) : null}
      {!localAdmin ? (
        <p className="fv-hint">{state.configured ? "Change the key" : "Add your key"} on the computer that runs this workspace.</p>
      ) : form ? (
        <form onSubmit={(event) => void submit(event)} className="fv-field">
          <ol className="apps-steps">
            <li>In <a href={DASHBOARD} target="_blank" rel="noreferrer noopener">your Composio dashboard</a>, open a project and copy its API key.</li>
            <li>Paste the key here.</li>
          </ol>
          <label htmlFor="settings-composio-key">Project API key</label>
          <div className="settings-inline">
            <input id="settings-composio-key" className="fv-input" type="password" autoComplete="off" spellCheck={false}
              maxLength={512} value={key} onChange={(event) => setKey(event.target.value)} />
            <button type="submit" className="fv-btn fv-btn--primary" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Save key"}</button>
            {replacing ? <button type="button" className="fv-btn fv-btn--ghost" onClick={() => { setKey(""); setReplacing(false); }}>Cancel</button> : null}
          </div>
        </form>
      ) : (
        <div className="settings-inline">
          <button type="button" className="fv-btn" disabled={busy} onClick={() => setReplacing(true)}>Replace key</button>
          <button type="button" className="fv-btn fv-btn--ghost" disabled={busy}
            onClick={() => void save(api.removeConnectionKey)}>Remove key</button>
        </div>
      )}
      <p className="fv-hint">
        Composio keeps what your agents send to these apps, and what comes back, for up to a year. Its free plan can't turn that off.
        {state.configured ? " Removing the key leaves your sign-ins at Composio, so disconnect the apps first if you want those gone too." : ""}
      </p>
    </section>
  );
}
