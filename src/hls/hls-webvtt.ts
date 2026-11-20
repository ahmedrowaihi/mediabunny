/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { MalformedInputError } from '../errors';
import { textEncoder } from '../misc';
import { MPEG_TS_TIMESCALE } from '../mpeg-ts/mpeg-ts-misc';
import { Muxer } from '../muxer';
import type { OutputSubtitleTrack } from '../output';
import { formatSubtitleTimestamp, type SubtitleCue, type SubtitleMetadata } from '../subtitles';
import type { Writer } from '../writer';

/** @internal */
export const WEBVTT_MIME_TYPE = 'text/vtt';

/** @internal */
export const WEBVTT_FILE_EXTENSION = '.vtt';

const DEFAULT_PREAMBLE = 'WEBVTT';

/** @internal */
export const buildWebvttSegment = (options: {
	preamble: string | null;
	startTimestamp: number;
	/** Where `startTimestamp` sits on the timeline the media segments carry. */
	mediaStartTimestamp: number;
	cues: SubtitleCue[];
}) => {
	const preamble = options.preamble ?? DEFAULT_PREAMBLE;
	const newlineIndex = preamble.indexOf('\n');
	const firstLine = newlineIndex === -1 ? preamble : preamble.slice(0, newlineIndex);
	const restOfPreamble = newlineIndex === -1 ? '' : preamble.slice(newlineIndex);

	// LOCAL is this document's own clock and MPEGTS is the transport stream's, which is the whole point
	// of the tag: stating the local time on both sides asserts they are the same clock, and
	// `mediaTimestampBase` is exactly the case where they are not.
	const timestampMap = `X-TIMESTAMP-MAP=LOCAL:${formatSubtitleTimestamp(options.startTimestamp)}`
		+ `,MPEGTS:${Math.round(options.mediaStartTimestamp * MPEG_TS_TIMESCALE)}`;

	let text = `${firstLine}\n${timestampMap}${restOfPreamble}\n`;

	for (const cue of options.cues) {
		text += '\n';

		if (cue.identifier) {
			text += `${cue.identifier}\n`;
		}

		text += formatSubtitleTimestamp(cue.timestamp)
			+ ' --> '
			+ formatSubtitleTimestamp(cue.timestamp + cue.duration);

		if (cue.settings) {
			text += ` ${cue.settings}`;
		}

		text += `\n${cue.text}\n`;
	}

	return text;
};

/** @internal */
export class WebvttMuxer extends Muxer {
	private writer!: Writer;
	private cues: SubtitleCue[] = [];

	/** The position on the cues' own timeline this document starts at: X-TIMESTAMP-MAP's LOCAL. */
	segmentStartTimestamp = 0;
	/** The same instant on the timeline the media segments carry: X-TIMESTAMP-MAP's MPEGTS. */
	mediaStartTimestamp = 0;
	/** The `WEBVTT` header block, verbatim. */
	preamble: string | null = null;

	async start() {
		this.writer = await this.output._getRootWriter(true);
	}

	async getMimeType() {
		return WEBVTT_MIME_TYPE;
	}

	async addEncodedVideoPacket(): Promise<void> {
		throw new MalformedInputError('WebVTT does not support video.');
	}

	async addEncodedAudioPacket(): Promise<void> {
		throw new MalformedInputError('WebVTT does not support audio.');
	}

	async addSubtitleCue(track: OutputSubtitleTrack, cue: SubtitleCue, meta?: SubtitleMetadata) {
		const release = await this.mutex.acquire();

		try {
			this.preamble ??= meta?.config?.description ?? null;
			this.cues.push(cue);
		} finally {
			release();
		}
	}

	async finalize() {
		const release = await this.mutex.acquire();

		try {
			this.writer.write(textEncoder.encode(buildWebvttSegment({
				preamble: this.preamble,
				startTimestamp: this.segmentStartTimestamp,
				mediaStartTimestamp: this.mediaStartTimestamp,
				cues: this.cues,
			})));

			await this.writer.flush();
		} finally {
			release();
		}
	}
}
