/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

const PACKET = 188;
const MOD27 = 2 ** 33 * 300;

/** Unwraps a 27 MHz clock against the one before it, so a programme crossing 2^33 stays monotonic. */
const unwrap = (ticks: number, previous: number) => {
	let out = ticks;
	while (out < previous - MOD27 / 2) {
		out += MOD27;
	}

	return out;
};

/**
 * Arrival time of each byte, 13818-1 2.4.2.3 eq. 2-4: t(i) = PCR(i'')/27MHz + (i - i'')/rate, with the
 * rate taken from the bytes between two successive PCRs over the time between them.
 */
export const arrivalModel = (bytes: Uint8Array) => {
	const pcrs: { byte: number; ticks: number }[] = [];
	let previous = 0;

	for (let at = 0; at + PACKET <= bytes.length; at += PACKET) {
		const ctl = (bytes[at + 3]! >> 4) & 0x3;
		if ((ctl === 2 || ctl === 3) && bytes[at + 4]! >= 7 && (bytes[at + 5]! & 0x10)) {
			const base = bytes[at + 6]! * 2 ** 25 + bytes[at + 7]! * 2 ** 17 + bytes[at + 8]! * 2 ** 9
				+ bytes[at + 9]! * 2 + ((bytes[at + 10]! >> 7) & 0x1);
			const raw = base * 300 + (((bytes[at + 10]! & 0x1) << 8) | bytes[at + 11]!);
			const ticks = pcrs.length === 0 ? raw : unwrap(raw, previous);
			previous = ticks;
			// i'' is the byte holding the last bit of the PCR base: the 6-byte field starts at at+6
			pcrs.push({ byte: at + 9, ticks });
		}
	}

	return (byte: number) => {
		if (pcrs.length < 2) {
			return null;
		}

		let i = pcrs.findIndex((pcr, n) => n + 1 < pcrs.length && pcrs[n + 1]!.byte > byte);
		if (i === -1) {
			i = pcrs.length - 2;
		}

		const a = pcrs[i]!;
		const b = pcrs[i + 1]!;
		const rate = (b.byte - a.byte) / ((b.ticks - a.ticks) / 27_000_000); // bytes per second
		return (a.ticks + (byte - a.byte) / rate * 27_000_000) / 27_000_000;
	};
};

/** Each PES on `pid` as its byte span and the PTS its header states, in seconds. */
export const pesSpans = (bytes: Uint8Array, pid: number) => {
	const out: { start: number; end: number; pts: number }[] = [];
	const readTimestamp = (at: number) =>
		((bytes[at]! >> 1 & 0x07) * 2 ** 30 + (bytes[at + 1]! << 22) + ((bytes[at + 2]! >> 1) << 15)
			+ (bytes[at + 3]! << 7) + (bytes[at + 4]! >> 1)) / 90_000;

	for (let at = 0; at + PACKET <= bytes.length; at += PACKET) {
		if (((bytes[at + 1]! & 0x1f) << 8 | bytes[at + 2]!) !== pid) {
			continue;
		}

		if (bytes[at + 1]! & 0x40) {
			let o = at + 4;
			if ((bytes[at + 3]! >> 4) & 0x2) {
				o += 1 + bytes[at + 4]!;
			}

			const flags = bytes[o + 7]!;
			out.push({ start: at, end: at + PACKET - 1, pts: (flags & 0xc0) === 0 ? NaN : readTimestamp(o + 9) });
		} else if (out.length > 0) {
			out[out.length - 1]!.end = at + PACKET - 1;
		}
	}

	return out;
};
