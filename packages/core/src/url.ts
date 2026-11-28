import { hostname } from 'node:os';
import { publicPageUrl } from './source-url.js';

export function publicSourceUrl(raw: string) {
  return publicPageUrl(raw, hostname());
}
