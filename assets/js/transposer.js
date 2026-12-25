/**
 * Vanilla Chord Transposer for Music In His Name
 * Zero-dependency, XSS-safe DOM-based chord chart renderer and transposer.
 */
(function (window)
{
    'use strict';

    const SHARP_NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const FLAT_NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

    // All 17 standard enharmonic spellings mapped to pitch classes 0..11
    const NOTE_TO_SEMITONE = {
        'C': 0,
        'C#': 1, 'Db': 1,
        'D': 2,
        'D#': 3, 'Eb': 3,
        'E': 4,
        'F': 5,
        'F#': 6, 'Gb': 6,
        'G': 7,
        'G#': 8, 'Ab': 8,
        'A': 9,
        'A#': 10, 'Bb': 10,
        'B': 11
    };

    // Key signature spelling preferences (major & relative minor)
    // C and Am intentionally default to flat spelling so borrowed Bb/Eb spell cleanly.
    const SHARP_MAJOR_KEYS = new Set(['G', 'D', 'A', 'E', 'B', 'F#', 'C#']);
    const FLAT_MAJOR_KEYS = new Set(['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb']);
    const SHARP_MINOR_KEYS = new Set(['Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m']);
    const FLAT_MINOR_KEYS = new Set(['Am', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);

    // Default spelling per pitch class for major keys when no explicit accidental is given
    // 0:C(flat), 1:Db(flat), 2:D(sharp), 3:Eb(flat), 4:E(sharp), 5:F(flat),
    // 6:F#(sharp), 7:G(sharp), 8:Ab(flat), 9:A(sharp), 10:Bb(flat), 11:B(sharp)
    const DEFAULT_PITCH_CLASS_USES_SHARPS = {
        0: false,
        1: false,
        2: true,
        3: false,
        4: true,
        5: false,
        6: true,
        7: true,
        8: false,
        9: true,
        10: false,
        11: true
    };

    // Chord extension building blocks (case-sensitive root [A-G][#b]?)
    const CHORD_EXT_UNIT =
        '(?:maj(?:\\d{1,2})?|min(?:\\d{1,2})?|dim(?:\\d{1,2})?|aug(?:\\d{1,2})?|sus(?:2|4)?|(?:add|no|omit)\\d{1,2}|M(?:\\d{1,2})?|m(?:\\d{1,2})?|6\\/9|(?:[#b+\\-](?:3|5|9|11|13))|11|13|[245679]|\\+|-|Δ|°|ø)';
    const CHORD_PAREN_MOD =
        '\\((?:maj(?:\\d{1,2})?|min(?:\\d{1,2})?|dim(?:\\d{1,2})?|aug(?:\\d{1,2})?|sus(?:2|4)?|(?:add|no|omit)\\d{1,2}|M(?:\\d{1,2})?|m(?:\\d{1,2})?|6\\/9|(?:[#b+\\-](?:3|5|9|11|13))|11|13|[245679]|\\+|-|Δ|°|ø)+\\)';
    const CHORD_CORE_REGEX = new RegExp(`^([A-G][#b]?)((?:${CHORD_EXT_UNIT}|${CHORD_PAREN_MOD})*)(?:\\/([A-G][#b]?))?$`);

    // Non-chord musical annotations allowed on a chord line
    const ANNOTATION_TOKEN_REGEX =
        /^(?:\|{1,2}|:\||\|:|\/|-|–|—|\*|•|N\.?C\.?|x\d{1,2}|\d{1,2}x|(?:\((?:\d{1,2}x|x\d{1,2}|hold|ring|mute|stop|build|soft|quiet|loud|in|out|pause|break|rit\.?|fade|tag|repeat|rest|tacet|solo|drums|bass|keys|guitar|piano|pad|organ|vox|bgvs?|all|band|acapella)\))|(?:\[(?:\d{1,2}x|x\d{1,2}|hold|ring|mute|stop|build|soft|quiet|loud|in|out|pause|break|rit\.?|fade|tag|repeat|rest|tacet|solo|drums|bass|keys|guitar|piano|pad|organ|vox|bgvs?|all|band|acapella)\]))$/i;

    const KEY_HEADER_REGEX = /^([A-G][#b]?)(m?)$/;

    function normalizeSemitone(value)
    {
        return ((value % 12) + 12) % 12;
    }

    function parseKeyName(keyStr)
    {
        const cleaned = String(keyStr || '').replace(/^\[|\]$/g, '').trim();
        const match = cleaned.match(KEY_HEADER_REGEX);
        if (!match)
        {
            return { root: 'C', isMinor: false, semitone: 0, valid: false, normalized: 'C' };
        }
        const root = match[1];
        const isMinor = match[2] === 'm';
        const semitone = NOTE_TO_SEMITONE[root];
        if (typeof semitone !== 'number')
        {
            return { root: 'C', isMinor: false, semitone: 0, valid: false, normalized: 'C' };
        }
        return { root, isMinor, semitone, valid: true, normalized: root + (isMinor ? 'm' : '') };
    }

    function shouldUseSharpsForKey(keyStr)
    {
        const parsed = parseKeyName(keyStr);
        if (!parsed.valid) return false;

        if (parsed.isMinor)
        {
            if (SHARP_MINOR_KEYS.has(parsed.normalized)) return true;
            if (FLAT_MINOR_KEYS.has(parsed.normalized)) return false;
            // Fallback using relative major (+3 semitones)
            const relMajor = normalizeSemitone(parsed.semitone + 3);
            if (parsed.root.includes('#')) return true;
            if (parsed.root.includes('b')) return false;
            return !!DEFAULT_PITCH_CLASS_USES_SHARPS[relMajor];
        }

        if (SHARP_MAJOR_KEYS.has(parsed.normalized)) return true;
        if (FLAT_MAJOR_KEYS.has(parsed.normalized)) return false;
        if (parsed.root.includes('#')) return true;
        if (parsed.root.includes('b')) return false;
        return !!DEFAULT_PITCH_CLASS_USES_SHARPS[parsed.semitone];
    }

    function getSpellingPreferenceForPitchClass(semitone, isMinor, explicitRoot)
    {
        if (explicitRoot && explicitRoot.includes('#')) return true;
        if (explicitRoot && explicitRoot.includes('b')) return false;

        const targetSemitone = isMinor ? normalizeSemitone(semitone + 3) : normalizeSemitone(semitone);
        return !!DEFAULT_PITCH_CLASS_USES_SHARPS[targetSemitone];
    }

    function getNoteName(semitone, useSharps)
    {
        const list = useSharps ? SHARP_NOTES : FLAT_NOTES;
        return list[normalizeSemitone(semitone)];
    }

    function parseChordToken(token)
    {
        if (!token) return null;

        let prefix = '';
        let suffix = '';
        let core = token;

        if (core.startsWith('(') && core.endsWith(')') && core.length > 2)
        {
            prefix = '(';
            suffix = ')';
            core = core.slice(1, -1);
        } else if (core.startsWith('[') && core.endsWith(']') && core.length > 2)
        {
            prefix = '[';
            suffix = ']';
            core = core.slice(1, -1);
        } else if (core.startsWith('(') || core.startsWith('[') || core.endsWith(')') || core.endsWith(']'))
        {
            // Reject unbalanced brackets on chord tokens
            // Exception: chord with balanced internal modifier like C(add9)
            const opensParen = (core.match(/\(/g) || []).length;
            const closesParen = (core.match(/\)/g) || []).length;
            if (opensParen !== closesParen || core.includes('[') || core.includes(']'))
            {
                return null;
            }
        }

        const match = core.match(CHORD_CORE_REGEX);
        if (!match) return null;

        const root = match[1];
        const ext = match[2] || '';
        const bass = match[3] || '';

        if (typeof NOTE_TO_SEMITONE[root] !== 'number') return null;
        if (bass && typeof NOTE_TO_SEMITONE[bass] !== 'number') return null;

        return {
            raw: token,
            prefix,
            root,
            rootSemitone: NOTE_TO_SEMITONE[root],
            ext,
            bass,
            bassSemitone: bass ? NOTE_TO_SEMITONE[bass] : null,
            suffix
        };
    }

    function transposeParsedChord(parsed, delta, useSharps)
    {
        const newRoot = getNoteName(parsed.rootSemitone + delta, useSharps);
        const newBass = parsed.bass ? '/' + getNoteName(parsed.bassSemitone + delta, useSharps) : '';
        return parsed.prefix + newRoot + parsed.ext + newBass + parsed.suffix;
    }

    function isChordLine(line)
    {
        if (typeof line !== 'string') return false;
        // Separate attached barlines so lines like "|G   C|" tokenize cleanly
        const normalized = line
            .replace(/(\|{1,2}|:\||\|:)/g, ' $1 ')
            .replace(/\s+/g, ' ')
            .trim();

        if (!normalized) return false;

        const tokens = normalized.split(' ');
        let chordCount = 0;

        for (let i = 0; i < tokens.length; i++)
        {
            const token = tokens[i];
            if (!token) continue;

            if (parseChordToken(token))
            {
                chordCount++;
                continue;
            }

            if (ANNOTATION_TOKEN_REGEX.test(token))
            {
                continue;
            }

            return false;
        }

        return chordCount >= 1;
    }

    function detectSongKey(songContent)
    {
        const text = String(songContent || '');
        const lines = text.split(/\r?\n/);

        for (let i = 0; i < lines.length; i++)
        {
            const trimmed = lines[i].trim();
            if (trimmed !== '')
            {
                const candidate = trimmed.replace(/^\[|\]$/g, '').trim();
                const parsed = parseKeyName(candidate);
                if (parsed.valid)
                {
                    return {
                        key: parsed.normalized,
                        contentStartIndex: i + 1,
                        detected: true
                    };
                }
                return {
                    key: 'C',
                    contentStartIndex: i,
                    detected: false
                };
            }
        }

        return { key: 'C', contentStartIndex: 0, detected: false };
    }

    function extractLyricsFromChords(chordsText)
    {
        if (!chordsText || typeof chordsText !== 'string') return '';

        const lines = chordsText.split(/\r?\n/);
        const detection = detectSongKey(chordsText);
        const startIdx = detection.detected ? detection.contentStartIndex : 0;

        const lyricLines = [];
        let consecutiveBlanks = 0;

        for (let i = startIdx; i < lines.length; i++)
        {
            const line = lines[i];
            if (isChordLine(line))
            {
                continue;
            }

            const trimmedRight = line.replace(/\s+$/, '');
            if (trimmedRight === '')
            {
                consecutiveBlanks++;
                if (consecutiveBlanks <= 2)
                {
                    lyricLines.push('');
                }
            } else
            {
                consecutiveBlanks = 0;
                lyricLines.push(trimmedRight);
            }
        }

        return lyricLines.join('\n').replace(/\s+$/, '');
    }

    function tokenizeChordLine(line)
    {
        // Splits into alternating whitespace/barline separators and content tokens
        const segments = line.split(/(\s+|\|{1,2}|:\||\|:)/);
        const items = [];
        for (let i = 0; i < segments.length; i++)
        {
            const seg = segments[i];
            if (!seg) continue;
            items.push(seg);
        }
        return items;
    }

    function resolvePreElement(preElementOrSelector)
    {
        if (!preElementOrSelector) return null;
        if (typeof preElementOrSelector === 'string')
        {
            return document.querySelector(preElementOrSelector);
        }
        return preElementOrSelector;
    }

    function init(preElementOrSelector, options)
    {
        const pre = resolvePreElement(preElementOrSelector);
        if (!pre) return null;

        const opts = options || {};
        const parent = pre.parentNode;

        // Remove any existing .transpose-keys sibling immediately preceding preElement
        let prev = pre.previousElementSibling;
        while (prev && prev.classList.contains('transpose-keys'))
        {
            const toRemove = prev;
            prev = prev.previousElementSibling;
            toRemove.remove();
        }

        // Read raw text before clearing
        const rawText = pre.textContent || '';
        const startKeyStr = opts.key || pre.getAttribute('data-key') || 'C';
        const startKey = parseKeyName(startKeyStr);
        const isMinor = startKey.isMinor;

        let activeSemitone = startKey.semitone;
        let useSharps = shouldUseSharpsForKey(startKey.normalized);

        if (opts.targetKey)
        {
            const parsedTarget = parseKeyName(opts.targetKey);
            if (parsedTarget.valid)
            {
                activeSemitone = parsedTarget.semitone;
                useSharps = shouldUseSharpsForKey(parsedTarget.normalized);
            }
        }

        // Clear <pre> safely
        while (pre.firstChild)
        {
            pre.removeChild(pre.firstChild);
        }

        const chordRecords = [];
        const lines = rawText.split(/\r?\n/);

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++)
        {
            const line = lines[lineIdx];
            const lineSpan = document.createElement('span');

            if (isChordLine(line))
            {
                const segments = tokenizeChordLine(line);
                for (let s = 0; s < segments.length; s++)
                {
                    const seg = segments[s];

                    if (/^\s+$/.test(seg) || /^(?:\|{1,2}|:\||\|:)$/.test(seg))
                    {
                        lineSpan.appendChild(document.createTextNode(seg));
                        continue;
                    }

                    const parsedChord = parseChordToken(seg);
                    if (parsedChord)
                    {
                        const chordSpan = document.createElement('span');
                        chordSpan.className = 'c';
                        chordSpan.setAttribute('data-orig-chord', seg);
                        const chordTextNode = document.createTextNode(seg);
                        chordSpan.appendChild(chordTextNode);
                        lineSpan.appendChild(chordSpan);

                        // Inspect immediately following whitespace node to keep alignment without drift
                        let trailingSpaceNode = null;
                        let origSpaceLen = 0;
                        let hasNextChord = false;

                        if (s + 1 < segments.length && /^\s+$/.test(segments[s + 1]))
                        {
                            const ws = segments[s + 1];
                            origSpaceLen = ws.length;
                            // Check if any chord follows on this same line
                            for (let k = s + 2; k < segments.length; k++)
                            {
                                if (parseChordToken(segments[k]))
                                {
                                    hasNextChord = true;
                                    break;
                                }
                            }
                            trailingSpaceNode = document.createTextNode(ws);
                            lineSpan.appendChild(trailingSpaceNode);
                            s++; // consumed whitespace segment
                        }

                        chordRecords.push({
                            parsed: parsedChord,
                            textNode: chordTextNode,
                            trailingSpaceNode: trailingSpaceNode,
                            origLen: seg.length,
                            origSpaceLen: origSpaceLen,
                            hasNextChord: hasNextChord
                        });
                    } else
                    {
                        lineSpan.appendChild(document.createTextNode(seg));
                    }
                }
            } else
            {
                lineSpan.appendChild(document.createTextNode(line));
            }

            pre.appendChild(lineSpan);
            if (lineIdx < lines.length - 1)
            {
                pre.appendChild(document.createTextNode('\n'));
            }
        }

        // Build toolbar: 12 key buttons + # / b enharmonic toggle
        const toolbar = document.createElement('div');
        toolbar.className = 'transpose-keys';
        toolbar.setAttribute('role', 'group');
        toolbar.setAttribute('aria-label', 'Transpose key');

        const keyLinks = [];
        for (let semitone = 0; semitone < 12; semitone++)
        {
            const a = document.createElement('a');
            a.href = '#';
            a.setAttribute('data-semitone', String(semitone));
            toolbar.appendChild(a);
            keyLinks.push(a);
        }

        const enharmonicBtn = document.createElement('a');
        enharmonicBtn.href = '#';
        enharmonicBtn.className = 'enharmonic-toggle';
        enharmonicBtn.title = 'Toggle sharps / flats';
        enharmonicBtn.setAttribute('role', 'button');
        enharmonicBtn.appendChild(document.createTextNode('# / b'));
        toolbar.appendChild(enharmonicBtn);

        if (parent)
        {
            parent.insertBefore(toolbar, pre);
        }

        function getCurrentKeyLabel()
        {
            return getNoteName(activeSemitone, useSharps) + (isMinor ? 'm' : '');
        }

        function applyTransposition()
        {
            const delta = normalizeSemitone(activeSemitone - startKey.semitone);

            for (let i = 0; i < chordRecords.length; i++)
            {
                const rec = chordRecords[i];
                const newChordText = transposeParsedChord(rec.parsed, delta, useSharps);
                rec.textNode.nodeValue = newChordText;

                if (rec.trailingSpaceNode)
                {
                    const lengthDelta = newChordText.length - rec.origLen;
                    const minSpace = rec.hasNextChord ? 1 : 0;
                    const targetSpace = Math.max(minSpace, rec.origSpaceLen - lengthDelta);
                    rec.trailingSpaceNode.nodeValue = ' '.repeat(targetSpace);
                }
            }

            // Update key buttons
            for (let i = 0; i < keyLinks.length; i++)
            {
                const link = keyLinks[i];
                const semi = i;
                const label = getNoteName(semi, useSharps) + (isMinor ? 'm' : '');
                link.textContent = label;
                if (semi === activeSemitone)
                {
                    link.classList.add('selected');
                    link.setAttribute('aria-pressed', 'true');
                } else
                {
                    link.classList.remove('selected');
                    link.setAttribute('aria-pressed', 'false');
                }
            }

            enharmonicBtn.setAttribute('aria-pressed', useSharps ? 'true' : 'false');
            enharmonicBtn.title = useSharps
                ? 'Showing sharps (#) — click to switch to flats (b)'
                : 'Showing flats (b) — click to switch to sharps (#)';
            enharmonicBtn.classList.toggle('sharps-active', useSharps);
            enharmonicBtn.classList.toggle('flats-active', !useSharps);

            pre.setAttribute('data-current-key', getCurrentKeyLabel());
        }

        function notifyChange()
        {
            if (typeof opts.onKeyChange === 'function')
            {
                opts.onKeyChange(getCurrentKeyLabel());
            }
        }

        toolbar.addEventListener('click', (event) =>
        {
            const link = event.target.closest('a');
            if (!link || !toolbar.contains(link)) return;
            event.preventDefault();

            if (link.classList.contains('enharmonic-toggle'))
            {
                useSharps = !useSharps;
                applyTransposition();
                notifyChange();
                return;
            }

            const semiAttr = link.getAttribute('data-semitone');
            if (semiAttr !== null)
            {
                const targetSemitone = parseInt(semiAttr, 10);
                if (!Number.isNaN(targetSemitone))
                {
                    activeSemitone = normalizeSemitone(targetSemitone);
                    // Preserve user's explicit spelling when selecting the same key? No, adopt canonical spelling for new key.
                    useSharps = getSpellingPreferenceForPitchClass(activeSemitone, isMinor, '');
                    applyTransposition();
                    notifyChange();
                }
            }
        });

        applyTransposition();

        return {
            getKey: getCurrentKeyLabel,
            setKey: function (newKeyStr)
            {
                const parsed = parseKeyName(newKeyStr);
                if (!parsed.valid) return;
                activeSemitone = parsed.semitone;
                useSharps = shouldUseSharpsForKey(parsed.normalized);
                applyTransposition();
                notifyChange();
            },
            toggleEnharmonic: function ()
            {
                useSharps = !useSharps;
                applyTransposition();
                notifyChange();
            },
            destroy: function ()
            {
                if (toolbar.parentNode) toolbar.remove();
            }
        };
    }

    window.musoTransposer = {
        init: init,
        isChordLine: isChordLine,
        extractLyricsFromChords: extractLyricsFromChords,
        detectSongKey: detectSongKey,
        SHARP_NOTES: SHARP_NOTES,
        FLAT_NOTES: FLAT_NOTES
    };
})(window);
