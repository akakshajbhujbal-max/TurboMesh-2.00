/**
 * API keys and tokens, encrypted by the operating system. A key is bound to the address it was
 * entered for, so changing the address can never send the key somewhere new.
 */
import path from 'node:path';
import { SECRET_NAMES, type AgentId, type SecretName, type SecretStatus } from '../shared/types';
import { readJson, writeJson } from './files';

export interface Cipher {
  encrypt(text: string): string | Promise<string>;
  decrypt(data: string): string | Promise<string>;
}

type Stored = Partial<Record<SecretName, { data: string; origin: string }>>;

const SERVICE: Partial<Record<AgentId, string>> = {
  claude: 'https://api.anthropic.com',
  codex: 'https://api.openai.com',
};

/** The place a key for this agent would be sent. Empty when there is none yet. */
export function endpointOrigin(secret: SecretName, baseUrl: string): string {
  if (secret === 'cloudflare') return 'cloudflare';
  const address = baseUrl || SERVICE[secret] || '';
  return address ? new URL(address).origin : '';
}

export class SecretStore {
  private readonly file: string;

  constructor(
    dataDir: string,
    private readonly cipher: Cipher | null,
  ) {
    this.file = path.join(dataDir, 'secrets.json');
  }

  async set(name: SecretName, value: string, origin: string): Promise<void> {
    const stored = await readJson<Stored>(this.file, {});
    if (!value) {
      delete stored[name];
    } else {
      if (!this.cipher) throw new Error('Windows encryption is not available, so the key was not saved.');
      if (!origin) throw new Error('Enter and save the address first, then the key.');
      stored[name] = { data: await this.cipher.encrypt(value), origin };
    }
    await writeJson(this.file, stored);
  }

  /** The secret, only if it was entered for this origin. */
  async get(name: SecretName, origin: string): Promise<string> {
    const entry = (await readJson<Stored>(this.file, {}))[name];
    if (!entry || entry.origin !== origin || !this.cipher) return '';
    return this.cipher.decrypt(entry.data);
  }

  async status(): Promise<SecretStatus> {
    const stored = await readJson<Stored>(this.file, {});
    return Object.fromEntries(
      SECRET_NAMES.map((name) => [name, { saved: Boolean(stored[name]), origin: stored[name]?.origin ?? '' }]),
    ) as SecretStatus;
  }
}
