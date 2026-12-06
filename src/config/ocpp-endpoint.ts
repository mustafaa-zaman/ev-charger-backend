import { env } from './env.js';

export function chargerWssUrl(identity:string):string {
  const base=env.OCPP_PUBLIC_WSS_BASE_URL??`ws://127.0.0.1:${env.PORT}`;
  return new URL(`/ocpp/${encodeURIComponent(identity)}`,base).toString();
}
