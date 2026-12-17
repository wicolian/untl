export type AssistantConfig = {
  name: string;
  instruction?: string;
  suggestions?: string[];
  actions?: boolean;
};

export type AssistantPublic = {
  name: string;
  suggestions?: string[];
  actions?: boolean;
};

export type EmbedConfig = { origins: string[] };

export type AssistAction =
  | { op: "add"; fields: Record<string, unknown>; label: string }
  | { op: "update"; id: string; fields: Record<string, unknown>; label: string }
  | { op: "run"; step: string; id?: string; label: string };

export type AssistReply = {
  answer: string;
  sources: string[];
  actions: AssistAction[];
  receipt?: { model: string; tokens: number; ms: number };
};
