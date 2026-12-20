// Synced lyrics for the cassette, read from .srt subtitle files.
// Follows the shared <audio> element while a song plays, and can be driven
// by hand (scrubTo) while the tape rewinds or fast-forwards.
//
// Every lyric line is turned into timed words, so the current line can light
// up word by word. For each song the best available source is used:
//   1. <Song>.srt (lines) + <Song>.words.srt (one word per cue): the lines
//      come from the first file, every word's exact time from the second
//   2. <Song>.srt alone (a line's time is shared between its words by length)

const EMPTY_MESSAGE = '♪♪ Song lyrics coming soon ♪♪';
const HOLD_SECONDS = 1.5; // keep a finished line on screen a little longer

// ---- Parsing ------------------------------------------------------------ //

const clock = (min, sec, fraction = '') =>
	Number(min) * 60 + Number(sec) + (fraction ? Number(`0.${fraction}`) : 0);

// Share a line's time between its words, weighted by word length.
function spreadWords(text, start, end) {
	const parts = text.split(/\s+/).filter(Boolean);
	const letters = parts.reduce((sum, word) => sum + word.length, 0) || 1;
	let time = start;
	return parts.map((word, i) => {
		const length = ((end - start) * word.length) / letters;
		const timed = { start: time, end: time + length, text: i < parts.length - 1 ? `${word} ` : word };
		time += length;
		return timed;
	});
}

// .srt → { cues: [{ start, end, words }], wordLevel }
export function parseSRT(raw) {
	const items = raw
		.replace(/^\uFEFF/, '')
		.replace(/\r/g, '')
		.trim()
		.split(/\n{2,}/)
		.map((block) => {
			const lines = block.split('\n');
			const at = lines.findIndex((line) => line.includes('-->'));
			if (at < 0) return null;
			const [from, to] = lines[at].split('-->').map((stamp) => {
				const m = stamp.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
				return m ? clock(Number(m[1]) * 60 + Number(m[2]), m[3], m[4]) : 0;
			});
			const text = lines.slice(at + 1).join(' ').replace(/<[^>]+>/g, '').trim();
			return text ? { start: from, end: to, text } : null;
		})
		.filter(Boolean)
		.sort((a, b) => a.start - b.start);

	if (!items.length) return { cues: [], wordLevel: false, items };

	// One word per cue? Then the file already has word timing.
	const sizes = items.map((item) => item.text.split(/\s+/).length).sort((a, b) => a - b);
	const wordLevel = sizes[Math.floor(sizes.length / 2)] <= 1;

	if (!wordLevel) {
		return {
			wordLevel,
			items,
			cues: items.map((item) => ({
				start: item.start,
				end: item.end,
				words: spreadWords(item.text, item.start, item.end),
			})),
		};
	}

	// Group single words back into lines: a pause, sentence end or 8 words starts a new line.
	const cues = [];
	let line = null;
	items.forEach((item) => {
		const last = line && line.words[line.words.length - 1];
		const breaks =
			!line || item.start - line.end > 0.7 || line.words.length >= 8 || /[.!?;]\s*$/.test(last.text);
		if (breaks) {
			line = { start: item.start, end: item.end, words: [] };
			cues.push(line);
		}
		line.words.push({ start: item.start, end: item.end, text: `${item.text} ` });
		line.end = item.end;
	});
	cues.forEach((cue) => {
		const last = cue.words[cue.words.length - 1];
		last.text = last.text.trimEnd();
	});
	return { cues, wordLevel, items };
}

// Lines from one .srt + word timing from another (one word per cue).
// Both files must contain the same words in the same order, or this gives up.
const plain = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function mergeLinesWithWords(lines, wordFile) {
	const timed = wordFile.items.flatMap((item) =>
		spreadWords(item.text, item.start, item.end).map((w) => ({ ...w, text: w.text.trim() }))
	);
	const texts = lines.cues.map((cue) => cue.words.map((w) => w.text.trim()));
	const total = texts.reduce((sum, line) => sum + line.length, 0);
	if (!total || total !== timed.length) return null;

	let at = 0;
	let same = 0;
	const cues = lines.cues.map((cue, n) => {
		const words = texts[n].map((text, i) => {
			const t = timed[at++];
			if (plain(t.text) === plain(text)) same += 1;
			return { start: t.start, end: t.end, text: i < texts[n].length - 1 ? `${text} ` : text };
		});
		return { start: cue.start, end: Math.max(cue.end, words[words.length - 1].end), words };
	});

	if (same / total < 0.95) return null; // the two files are not the same lyrics
	return { cues, wordLevel: true };
}

// Pick the best source for a song (see the list at the top of this file).
// If the word file is missing or doesn't match the lines, use the lines alone.
function choose(srt, words) {
	if (srt && srt.cues.length && words && words.items.length) {
		const merged = mergeLinesWithWords(srt, words);
		if (merged) return merged;
	}
	// A lone file still works: lines, or one word per cue grouped into lines.
	const alone = [srt, words].find((file) => file && file.cues.length);
	return alone || { cues: [] };
}

async function fetchText(url) {
	if (!url) return null;
	try {
		const res = await fetch(url);
		if (!res.ok) return null;
		// the dev server answers a missing file with the home page
		if ((res.headers.get('content-type') || '').includes('text/html')) return null;
		return await res.text();
	} catch {
		return null;
	}
}

// Index of the last cue that starts at or before `time` (-1 if none yet).
function findAt(list, time) {
	let low = 0;
	let high = list.length - 1;
	let found = -1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (list[mid].start <= time) {
			found = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	return found;
}

// ---- Display ------------------------------------------------------------ //

export class Lyrics {
	constructor(audio, element) {
		this.audio = audio;
		this.el = element;
		this.cache = new Map(); // urls -> parsed result, so replays don't refetch
		this.cues = [];
		this.lines = []; // one { el, spans } per cue
		this.state = 'loading'; // 'loading' | 'ready' | 'none'
		this.visible = false;
		this.frozen = false; // stopped: keep the last line on screen as it is
		this.scrubTime = null; // set while the tape is rewinding / forwarding
		this.currentLine = -1;
		this.frame = 0;
		this.token = 0;

		const loop = () => {
			this.render();
			this.frame = requestAnimationFrame(loop);
		};

		audio.addEventListener('play', () => {
			cancelAnimationFrame(this.frame);
			loop();
		});
		audio.addEventListener('pause', () => cancelAnimationFrame(this.frame));
		audio.addEventListener('ended', () => {
			cancelAnimationFrame(this.frame);
			this.hide();
		});
		audio.addEventListener('seeked', () => this.render());
	}

	// files = { srt, words } urls. A file that doesn't exist is fine.
	async load(files) {
		const mine = ++this.token;
		if (!this.frozen) this.clear(); // a stopped tape keeps showing its last line
		this.state = 'loading';

		const key = `${files.srt}|${files.words}`;
		let result = this.cache.get(key);
		if (!result) {
			const [srt, words] = await Promise.all([fetchText(files.srt), fetchText(files.words)]);
			result = choose(srt && parseSRT(srt), words && parseSRT(words));
			this.cache.set(key, result);
		}
		if (mine !== this.token) return; // a newer song was requested meanwhile

		this.cues = result.cues;
		this.state = this.cues.length ? 'ready' : 'none';
		this.currentLine = -1; // the next render draws from the new lines
		this.lines = this.cues.map((cue) => {
			const el = document.createElement('p');
			el.className = 'lyrics-line';
			const spans = cue.words.map((word) => {
				const span = document.createElement('span');
				span.className = 'lyrics-word';
				span.textContent = word.text;
				el.appendChild(span);
				return span;
			});
			return { el, spans };
		});
		this.render();
	}

	show() {
		this.visible = true;
		this.frozen = false;
		this.render();
	}

	// Stop / pause: leave whatever is on screen exactly as it is.
	freeze() {
		this.frozen = true;
	}

	// Song finished: clear the lyrics away.
	hide() {
		this.visible = false;
		this.frozen = false;
		this.clear();
	}

	// Play mode: follow the audio's own clock.
	follow() {
		this.scrubTime = null;
	}

	// Scrub mode: show the lyrics for a given time in the song.
	scrubTo(time) {
		this.scrubTime = time;
		this.visible = true;
		this.frozen = false;
		this.render();
	}

	clear() {
		this.currentLine = -1;
		this.el.classList.remove('lyrics-empty');
		this.el.replaceChildren();
	}

	render() {
		if (!this.visible || this.frozen || this.state === 'loading') return;

		if (this.state === 'none') {
			this.currentLine = -1;
			if (!this.el.classList.contains('lyrics-empty')) {
				this.el.classList.add('lyrics-empty');
				this.el.textContent = EMPTY_MESSAGE;
			}
			return;
		}

		this.el.classList.remove('lyrics-empty');
		const time = this.scrubTime ?? this.audio.currentTime;
		const at = findAt(this.cues, time);
		let line = -1;
		if (at >= 0) {
			const next = this.cues[at + 1];
			const holdUntil = Math.min(next ? next.start : Infinity, this.cues[at].end + HOLD_SECONDS);
			if (time < holdUntil) line = at;
		}

		if (line !== this.currentLine) {
			this.currentLine = line;
			this.el.replaceChildren(...(line >= 0 ? [this.lines[line].el] : []));
		}
		if (line < 0) return;

		const { spans } = this.lines[line];
		this.cues[line].words.forEach((word, i) => {
			const state = time >= word.end ? 'sung' : time >= word.start ? 'now' : '';
			if (spans[i].dataset.s !== state) {
				spans[i].dataset.s = state;
				spans[i].className = state ? `lyrics-word ${state}` : 'lyrics-word';
			}
		});
	}
}