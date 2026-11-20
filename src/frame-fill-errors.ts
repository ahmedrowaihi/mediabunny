/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

// Apart from the functions because `reference-pictures` and `skip-frames` both raise these and the
// former cannot import the latter.

/**
 * Base of every refusal {@link buildSkipFrames}, {@link buildKeyFrameFill} and
 * {@link referencePicturesAfter} make about the stream or samples they were given. A caller passing
 * an out-of-range option gets a `TypeError` instead, which is a mistake to fix rather than a case to
 * branch on.
 *
 * @group Codecs
 * @public
 */
export class FrameFillError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'FrameFillError';
	}
}

/**
 * The codec cannot carry the frames that were asked for: anything but AVC and HEVC for
 * `buildSkipFrames`, and anything but AVC for `buildKeyFrameFill`, whose `idr_pic_id` only AVC has.
 *
 * @group Codecs
 * @public
 */
export class UnsupportedFillCodecError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'UnsupportedFillCodecError';
	}
}

/**
 * The codec description carries no parameter sets these frames can be coded against, or its first
 * PPS names a different SPS than its first one.
 *
 * @group Codecs
 * @public
 */
export class MissingParameterSetsError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'MissingParameterSetsError';
	}
}

/**
 * The PPS enables tiles, so a picture would have to be divided on tile boundaries into one substream
 * each.
 *
 * @group Codecs
 * @public
 */
export class UnsupportedTilesError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'UnsupportedTilesError';
	}
}

/**
 * The sample handed to `buildKeyFrameFill` carries no IDR slice, so there is no key frame to repeat.
 *
 * @group Codecs
 * @public
 */
export class MissingKeyFrameError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'MissingKeyFrameError';
	}
}

/**
 * A coded sample cannot be read: a slice header that runs off the end of its NAL unit, a syntax
 * element whose bits state no valid value, or a length prefix that does not frame what follows it.
 *
 * This is what a damaged sample raises — the key frame handed to `buildKeyFrameFill`, or one of the
 * `precedingSamples` either `buildSkipFrames` or `referencePicturesAfter` walks. The message carries
 * what the reader said, so a log still names the field that failed.
 *
 * @group Codecs
 * @public
 */
export class MalformedSampleError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'MalformedSampleError';
	}
}

/**
 * Raised where a stream states marking this does not model, rather than returning a reference set
 * derived from a guess. Carries what it saw, so a caller can fall back on something specific.
 *
 * @group Codecs
 * @public
 */
export class UnsupportedReferenceMarkingError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'UnsupportedReferenceMarkingError';
	}
}

/**
 * Raised where a fill is asked to copy a picture the decoder no longer holds as a reference. The
 * decoded picture buffer is the limit, not this API: a picture that was never a reference, or whose
 * marking has since released it, cannot be copied however it is named.
 *
 * @group Codecs
 * @public
 */
export class ReferencePictureNotHeldError extends FrameFillError {
	constructor(message: string) {
		super(message);
		this.name = 'ReferencePictureNotHeldError';
	}
}

/**
 * Runs a read of coded bytes, naming whatever it raises about them. The bit readers are shared with
 * every demuxer here and report an overrun as a plain `Error`, which suits a format probe that will
 * be tried again as another format; a gap filler has no next format to try.
 *
 * @internal
 */
export const namingMalformedSamples = <T>(read: () => T): T => {
	try {
		return read();
	} catch (error) {
		if (error instanceof FrameFillError) {
			throw error;
		}

		const said = error instanceof Error ? error.message : String(error);
		throw new MalformedSampleError(`A coded sample could not be read: ${said}`);
	}
};
