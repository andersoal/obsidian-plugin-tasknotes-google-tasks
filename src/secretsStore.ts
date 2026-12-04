import { normalizePath, Vault } from "obsidian";
import type { TokenSet } from "./google/auth";

/** OAuth client credentials and tokens. Kept out of data.json; see SecretsStore. */
export interface Secrets {
	clientId: string;
	clientSecret: string;
	tokens: TokenSet | null;
}

export const DEFAULT_SECRETS: Secrets = { clientId: "", clientSecret: "", tokens: null };

const FILE_NAME = "secrets.json";

/**
 * Reads and writes secrets.json next to data.json (via the vault adapter, so this
 * works on every platform, not just desktop). Obsidian's plugin API has no secret
 * store, so this is the closest practical equivalent: keeping OAuth credentials and
 * tokens out of the settings file that also holds every other (non-sensitive)
 * setting, so a vault kept in git or another plaintext backup can exclude just this
 * one small file. See the README for the recommended .gitignore entry.
 */
export class SecretsStore {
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
}
