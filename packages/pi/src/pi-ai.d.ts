declare module '@earendil-works/pi-ai/compat' {
  import type { PiAI } from './host';
  export const envApiKeyAuth: PiAI['envApiKeyAuth'];
  export const openAIResponsesApi: PiAI['openAIResponsesApi'];
  export const getCurrentTools: PiAI['getCurrentTools'];
}

declare module '@earendil-works/pi-coding-agent' {
  export function getAgentDir(): string;
}
