/**
 * AnimationStore — the fs adapter for delivered animation videos:
 * data/animations/<chatId>/<file>.mp4 (implements core/ports.ts
 * AnimationStore). Ids and file names are validated before they touch a
 * path; nothing outside the session's folder is ever resolved.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { isAnimationFileName } from "../core/contracts.ts";
import type { AnimationStore } from "../core/ports.ts";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function chatDir(chatId: string): string {
	if (!SAFE_ID.test(chatId)) throw new Error(`Invalid chat id: ${chatId}`);
	return path.join(/* turbopackIgnore: true */ PATHS.animations, chatId);
}

export const animationStore: AnimationStore = {
	reserve(chatId, jobId) {
		if (!SAFE_ID.test(jobId)) throw new Error(`Invalid job id: ${jobId}`);
		const dir = chatDir(chatId);
		fs.mkdirSync(dir, { recursive: true });
		const file = `${jobId}.mp4`;
		return { path: path.join(dir, file), file };
	},
	resolve(chatId, file) {
		if (!SAFE_ID.test(chatId) || !isAnimationFileName(file)) return null;
		const full = path.join(chatDir(chatId), file);
		try {
			return fs.statSync(full).isFile() ? full : null;
		} catch {
			return null;
		}
	},
	deleteForChat(chatId) {
		if (!SAFE_ID.test(chatId)) return;
		fs.rmSync(chatDir(chatId), { recursive: true, force: true });
	},
};
