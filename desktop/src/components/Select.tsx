import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Plus } from "lucide-react";
import type { ReactNode } from "react";
import type { Agent } from "../api/types";
import { harnessLabel } from "../lib/agents";
import { AgentAvatar } from "./Avatar";

export interface SelectOption {
  value: string;
  label: string;
  /** Quiet text after the label, such as the agent's CLI. */
  detail?: string;
  icon?: ReactNode;
}

export function agentOption(agent: Agent): SelectOption {
  return { value: agent.agent_id, label: agent.handle, detail: `${harnessLabel(agent.harness)} · ${agent.model}`, icon: <AgentAvatar agent={agent} /> };
}

function OptionText({ option }: { option: SelectOption }) {
  return (
    <>
      {option.icon}
      <span className="fv-select-label">{option.label}</span>
      {option.detail ? <span className="fv-meta fv-select-detail">{option.detail}</span> : null}
    </>
  );
}

/** Opens at the current choice, as a native select does. */
function focusChosen(item: HTMLElement | null) {
  if (item) requestAnimationFrame(() => item.focus());
}

interface SelectProps {
  id: string;
  /** What is being chosen. A visible <label htmlFor={id}> says the same. */
  label: string;
  value: string;
  options: SelectOption[];
  /** Shown while no option has this value. */
  placeholder: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** One choice from a short list, in the app's own menu instead of the system's. */
export function Select({ id, label, value, options, placeholder, disabled, onChange }: SelectProps) {
  const chosen = options.find((option) => option.value === value);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" id={id} className="fv-select" disabled={disabled} aria-label={`${label}: ${chosen?.label ?? placeholder}`}>
          {chosen ? <OptionText option={chosen} /> : <span className="fv-select-label fv-select-placeholder">{placeholder}</span>}
          <ChevronDown className="fv-select-chevron" aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="fv-menu fv-glass fv-select-menu" align="start" sideOffset={6} collisionPadding={8} aria-label={label}>
          <DropdownMenu.RadioGroup value={value} onValueChange={(next) => { if (next !== value) onChange(next); }}>
            {options.map((option) => (
              <DropdownMenu.RadioItem key={option.value} ref={option === chosen ? focusChosen : undefined} className="fv-menu-item"
                value={option.value} textValue={option.label}>
                <OptionText option={option} />
                <DropdownMenu.ItemIndicator className="fv-select-check"><Check /></DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** A button that adds one of the listed things. Unlike Select, it holds no value. */
export function AddMenu({ label, options, disabled, onAdd }: {
  label: string; options: SelectOption[]; disabled?: boolean; onAdd: (value: string) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="fv-btn fv-add-menu" disabled={disabled}><Plus /> {label}</button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="fv-menu fv-glass fv-select-menu" align="start" sideOffset={6} collisionPadding={8}>
          {options.map((option) => (
            <DropdownMenu.Item key={option.value} className="fv-menu-item" textValue={option.label} onSelect={() => onAdd(option.value)}>
              <OptionText option={option} />
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
