import { App, normalizePath, Vault } from "obsidian";
import type { TokenSet } from "./google/auth";

/** OAuth client credentials and tokens. Kept out of data.json; see SecretsStore. */
export interface Secrets {
	clientId: string;
	clientSecret: string;
	tokens: TokenSet | null;
}

export const DEFAULT_SECRETS: Secrets = { clientId: "", clientSecret: "", tokens: null };

/** Where secrets are kept, chosen in settings. "file" is the default and keeps existing installs working as before. */
export type SecretsBackend = "file" | "os";

export interface SecretsStore {
	load(): Promise<Secrets>;
	save(secrets: Secrets): Promise<void>;
	/** Best-effort: remove whatever this backend holds, used when the user switches to the other one. */
	clear(): Promise<void>;
}

const FILE_NAME = "secrets.json";

/**
 * Reads and writes secrets.json next to data.json (via the vault adapter, so this
 * works on every platform, not just desktop). A plain file, so Obsidian Sync, git
 * or any other file-based backup moves it like any other vault file: sign-in
 * follows you to another device. It sits unencrypted on disk, same as every other
 * vault file; see the README for a .gitignore recommendation if this vault is also
 * a git repo.
 */
export class FileSecretsStore implements SecretsStore {
	constructor(private adapter: Vault["adapter"], private pluginDir: string) {}

	private get path(): string {
		return normalizePath(`${this.pluginDir}/${FILE_NAME}`);
	}

	async load(): Promise<Secrets> {
		try {
			return { ...DEFAULT_SECRETS, ...JSON.parse(await this.adapter.read(this.path)) };
		} catch {
			return { ...DEFAULT_SECRETS };
		}
	}

	async save(secrets: Secrets): Promise<void> {
		await this.adapter.write(this.path, JSON.stringify(secrets));
	}

	async clear(): Promise<void> {
		try {
			if (await this.adapter.exists(this.path)) await this.adapter.remove(this.path);
		} catch {
			/* best-effort */
		}
	}
}

/** One Secret Storage entry (Settings → Keychain) holds all three fields as JSON. */
const OS_SECRET_ID = "tasknotes-google-tasks-oauth";

/**
 * Keeps OAuth credentials and tokens in Obsidian's own Secret Storage (Settings →
 * Keychain, since 1.11.4), encrypted at rest by the OS. This does NOT follow you
 * to another device or mobile through Obsidian Sync — Secret Storage is encrypted
 * per-device, so you'd sign in again there. Use this only if you don't sync this
 * vault to another device, or want the secret off disk in readable form on this
 * one.
 */
export class OsSecretsStore implements SecretsStore {
	constructor(private app: App) {}

	async load(): Promise<Secrets> {
		const raw = this.app.secretStorage.getSecret(OS_SECRET_ID);
		if (!raw) return { ...DEFAULT_SECRETS };
		try {
			return { ...DEFAULT_SECRETS, ...JSON.parse(raw) };
		} catch {
			return { ...DEFAULT_SECRETS };
		}
	}

	async save(secrets: Secrets): Promise<void> {
		this.app.secretStorage.setSecret(OS_SECRET_ID, JSON.stringify(secrets));
	}

	async clear(): Promise<void> {
		// SecretStorage has no delete; overwriting with an empty value is as close as the API allows.
		this.app.secretStorage.setSecret(OS_SECRET_ID, "");
	}
}

export function createSecretsStore(backend: SecretsBackend, app: App, pluginDir: string): SecretsStore {
	return backend === "os" ? new OsSecretsStore(app) : new FileSecretsStore(app.vault.adapter, pluginDir);
}
