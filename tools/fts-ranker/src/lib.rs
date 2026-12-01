//! High-speed WebAssembly FTS5 candidate scorer & ranker for openCalory.
//!
//! Designed for zero-copy binary linear-memory exchange with both:
//! - Browser OPFS SQLite-WASM Web Worker (`src/lib/foods/catalog-worker.ts`)
//! - Next.js Node.js / Vercel / Docker server (`src/lib/foods/server-catalog.ts`)
//!
//! Binary request layout (little-endian):
//!   limit: u32
//!   has_region: u32 (0 | 1)
//!   [if has_region == 1] region_len: u32, region_utf8: [u8; region_len]
//!   query_token_count: u32
//!   repeat query_token_count:
//!     len: u32, utf8: [u8; len]
//!   candidate_count: u32
//!   repeat candidate_count:
//!     bm25: f64
//!     accuracy_tier: f64
//!     search_rank: f64
//!     name_len: u32, name_utf8: [u8; name_len]
//!     brand_len: u32, brand_utf8: [u8; brand_len]
//!     aliases_len: u32, aliases_utf8: [u8; aliases_len]
//!     region_len: u32, region_utf8: [u8; region_len]
//!
//! Binary response layout (written to OUTPUT_BUF, returned count = ranked indices):
//!   [u32; out_count] — 0-based indices into the input candidates array in ranked order.

use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::HashSet;

use unicode_normalization::UnicodeNormalization;

struct WasmState {
    in_buf: Vec<u8>,
    out_buf: Vec<u32>,
    scratch: ScoreScratch,
    scored: Vec<ScoredItem>,
}

impl WasmState {
    fn new() -> Self {
        Self {
            in_buf: Vec::with_capacity(64 * 1024),
            out_buf: Vec::with_capacity(128),
            scratch: ScoreScratch::new(),
            scored: Vec::with_capacity(256),
        }
    }
}

thread_local! {
    static STATE: RefCell<WasmState> = RefCell::new(WasmState::new());
}

/// Ensures the input buffer has at least `min_cap` bytes and returns its pointer in WASM linear memory.
#[no_mangle]
pub extern "C" fn alloc_input(min_cap: u32) -> *mut u8 {
    STATE.with(|cell| {
        let mut st = cell.borrow_mut();
        let needed = min_cap as usize;
        if st.in_buf.len() < needed {
            st.in_buf.resize(needed, 0);
        }
        st.in_buf.as_mut_ptr()
    })
}

/// Returns the pointer to the output `u32` index array in WASM linear memory.
#[no_mangle]
pub extern "C" fn output_ptr() -> *const u32 {
    STATE.with(|cell| cell.borrow().out_buf.as_ptr())
}

/// Scores and ranks candidates encoded in `in_buf[..in_len]`.
/// Returns the number of winning indices written to `output_ptr()`, or `u32::MAX` on malformed input.
#[no_mangle]
pub extern "C" fn rank_candidates_bin(in_len: u32) -> u32 {
    STATE.with(|cell| {
        let mut st = cell.borrow_mut();
        let WasmState {
            in_buf,
            out_buf,
            scratch,
            scored,
        } = &mut *st;

        out_buf.clear();
        scored.clear();

        let total = in_len as usize;
        if total > in_buf.len() {
            return u32::MAX;
        }
        let data = &in_buf[..total];
        let mut reader = BinReader::new(data);

        let limit = match reader.read_u32() {
            Some(v) => v as usize,
            None => return u32::MAX,
        };
        let has_region = match reader.read_u32() {
            Some(v) => v != 0,
            None => return u32::MAX,
        };
        let region_opt = if has_region {
            match reader.read_str() {
                Some(s) => Some(s),
                None => return u32::MAX,
            }
        } else {
            None
        };

        let qt_count = match reader.read_u32() {
            Some(v) => v as usize,
            None => return u32::MAX,
        };
        let mut query_tokens: Vec<&str> = Vec::with_capacity(qt_count);
        for _ in 0..qt_count {
            match reader.read_str() {
                Some(s) => query_tokens.push(s),
                None => return u32::MAX,
            }
        }

        let cand_count = match reader.read_u32() {
            Some(v) => v as usize,
            None => return u32::MAX,
        };

        if cand_count == 0 || limit == 0 {
            return 0;
        }

        let q = QueryPrecomp::new(&query_tokens, region_opt);
        scored.reserve(cand_count);

        for i in 0..cand_count {
            let bm25 = match reader.read_f64() {
                Some(v) => v,
                None => return u32::MAX,
            };
            let accuracy_tier = match reader.read_f64() {
                Some(v) => v,
                None => return u32::MAX,
            };
            let search_rank = match reader.read_f64() {
                Some(v) => v,
                None => return u32::MAX,
            };
            let name = match reader.read_str() {
                Some(s) => s,
                None => return u32::MAX,
            };
            let brand = match reader.read_str() {
                Some(s) => s,
                None => return u32::MAX,
            };
            let aliases = match reader.read_str() {
                Some(s) => s,
                None => return u32::MAX,
            };
            let region = match reader.read_str() {
                Some(s) => s,
                None => return u32::MAX,
            };

            let score = score_candidate_fields(
                bm25,
                name,
                brand,
                aliases,
                region,
                accuracy_tier,
                search_rank,
                &q,
                scratch,
            );

            scored.push(ScoredItem {
                index: i as u32,
                score,
                accuracy_tier,
                search_rank,
                name_utf16_len: utf16_len(name),
            });
        }

        scored.sort_by(|a, b| {
            if b.score != a.score {
                return js_sort_diff(b.score - a.score);
            }
            if a.accuracy_tier != b.accuracy_tier {
                return js_sort_diff(a.accuracy_tier - b.accuracy_tier);
            }
            if b.search_rank != a.search_rank {
                return js_sort_diff(b.search_rank - a.search_rank);
            }
            a.name_utf16_len.cmp(&b.name_utf16_len)
        });

        let take = scored.len().min(limit);
        out_buf.reserve(take);
        for item in scored.iter().take(take) {
            out_buf.push(item.index);
        }

        take as u32
    })
}

struct BinReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> BinReader<'a> {
    #[inline]
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    #[inline]
    fn read_u32(&mut self) -> Option<u32> {
        let end = self.pos.checked_add(4)?;
        if end > self.buf.len() {
            return None;
        }
        let val = u32::from_le_bytes([
            self.buf[self.pos],
            self.buf[self.pos + 1],
            self.buf[self.pos + 2],
            self.buf[self.pos + 3],
        ]);
        self.pos = end;
        Some(val)
    }

    #[inline]
    fn read_f64(&mut self) -> Option<f64> {
        let end = self.pos.checked_add(8)?;
        if end > self.buf.len() {
            return None;
        }
        let val = f64::from_le_bytes([
            self.buf[self.pos],
            self.buf[self.pos + 1],
            self.buf[self.pos + 2],
            self.buf[self.pos + 3],
            self.buf[self.pos + 4],
            self.buf[self.pos + 5],
            self.buf[self.pos + 6],
            self.buf[self.pos + 7],
        ]);
        self.pos = end;
        Some(val)
    }

    #[inline]
    fn read_str(&mut self) -> Option<&'a str> {
        let len = self.read_u32()? as usize;
        let end = self.pos.checked_add(len)?;
        if end > self.buf.len() {
            return None;
        }
        let s = std::str::from_utf8(&self.buf[self.pos..end]).ok()?;
        self.pos = end;
        Some(s)
    }
}

#[inline]
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

#[inline]
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

#[inline]
fn utf16_len(s: &str) -> usize {
    if s.is_ascii() {
        s.len()
    } else {
        s.encode_utf16().count()
    }
}

#[inline]
fn is_subpart_penalty_token(tok: &str) -> bool {
    matches!(
        tok,
        "yolk"
            | "white"
            | "whites"
            | "dried"
            | "powder"
            | "powdered"
            | "dehydrated"
            | "shell"
            | "substitute"
            | "frozen"
            | "pasteurized"
            | "peel"
            | "skin"
            | "leaves"
            | "leaf"
            | "bran"
            | "germ"
            | "flour"
            | "starch"
            | "juice"
            | "syrup"
            | "baby"
            | "infant"
            | "formula"
    )
}

fn normalize_for_scoring_into(text: &str, out: &mut String, token_ranges: &mut Vec<(usize, usize)>) {
    out.clear();
    token_ranges.clear();
    if text.is_empty() {
        return;
    }

    if text.is_ascii() {
        let mut need_space = false;
        let mut tok_start: Option<usize> = None;
        for &b in text.as_bytes() {
            if b.is_ascii_alphanumeric() {
                if need_space && !out.is_empty() {
                    if let Some(s) = tok_start {
                        token_ranges.push((s, out.len()));
                    }
                    out.push(' ');
                    tok_start = Some(out.len());
                } else if tok_start.is_none() {
                    tok_start = Some(out.len());
                }
                need_space = false;
                out.push(b.to_ascii_lowercase() as char);
            } else {
                need_space = true;
            }
        }
        if let Some(s) = tok_start {
            token_ranges.push((s, out.len()));
        }
        return;
    }

    let mut need_space = false;
    let mut tok_start: Option<usize> = None;
    for ch in text.nfkd() {
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            continue;
        }
        for lc in ch.to_lowercase() {
            if lc.is_alphabetic() || lc.is_numeric() {
                if need_space && !out.is_empty() {
                    if let Some(s) = tok_start {
                        token_ranges.push((s, out.len()));
                    }
                    out.push(' ');
                    tok_start = Some(out.len());
                } else if tok_start.is_none() {
                    tok_start = Some(out.len());
                }
                need_space = false;
                out.push(lc);
            } else {
                need_space = true;
            }
        }
    }
    if let Some(s) = tok_start {
        token_ranges.push((s, out.len()));
    }
}

fn normalize_for_scoring_str(text: &str, out: &mut String) {
    out.clear();
    if text.is_empty() {
        return;
    }
    if text.is_ascii() {
        let mut need_space = false;
        for &b in text.as_bytes() {
            if b.is_ascii_alphanumeric() {
                if need_space && !out.is_empty() {
                    out.push(' ');
                }
                need_space = false;
                out.push(b.to_ascii_lowercase() as char);
            } else {
                need_space = true;
            }
        }
        return;
    }

    let mut need_space = false;
    for ch in text.nfkd() {
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            continue;
        }
        for lc in ch.to_lowercase() {
            if lc.is_alphabetic() || lc.is_numeric() {
                if need_space && !out.is_empty() {
                    out.push(' ');
                }
                need_space = false;
                out.push(lc);
            } else {
                need_space = true;
            }
        }
    }
}

struct DlScratch {
    prev2: Vec<usize>,
    prev1: Vec<usize>,
    curr: Vec<usize>,
    a_u16: Vec<u16>,
    b_u16: Vec<u16>,
}

impl DlScratch {
    fn new() -> Self {
        Self {
            prev2: Vec::with_capacity(64),
            prev1: Vec::with_capacity(64),
            curr: Vec::with_capacity(64),
            a_u16: Vec::with_capacity(64),
            b_u16: Vec::with_capacity(64),
        }
    }

    /// Optimal String Alignment distance with mathematically exact early exit when distance > 2.
    fn distance_bounded2_bytes(&mut self, a: &[u8], b: &[u8]) -> usize {
        let la = a.len();
        let lb = b.len();
        if la == 0 {
            return lb;
        }
        if lb == 0 {
            return la;
        }

        let cols = lb + 1;
        if self.prev2.len() < cols {
            self.prev2.resize(cols, 0);
            self.prev1.resize(cols, 0);
            self.curr.resize(cols, 0);
        }

        for j in 0..=lb {
            self.prev1[j] = j;
        }
        let mut prev1_min = 0usize;

        for i in 1..=la {
            self.curr[0] = i;
            let mut curr_min = i;
            let ai = a[i - 1];
            for j in 1..=lb {
                let bj = b[j - 1];
                let cost = usize::from(ai != bj);
                let mut val = (self.prev1[j] + 1)
                    .min(self.curr[j - 1] + 1)
                    .min(self.prev1[j - 1] + cost);
                if i > 1 && j > 1 && ai == b[j - 2] && a[i - 2] == bj {
                    val = val.min(self.prev2[j - 2] + 1);
                }
                self.curr[j] = val;
                if val < curr_min {
                    curr_min = val;
                }
            }
            if prev1_min > 2 && curr_min > 2 {
                return 3;
            }
            prev1_min = curr_min;
            std::mem::swap(&mut self.prev2, &mut self.prev1);
            std::mem::swap(&mut self.prev1, &mut self.curr);
        }

        self.prev1[lb]
    }

    fn distance_bounded2(&mut self, a: &str, b: &str) -> usize {
        if a.is_ascii() && b.is_ascii() {
            return self.distance_bounded2_bytes(a.as_bytes(), b.as_bytes());
        }

        self.a_u16.clear();
        self.a_u16.extend(a.encode_utf16());
        self.b_u16.clear();
        self.b_u16.extend(b.encode_utf16());

        let la = self.a_u16.len();
        let lb = self.b_u16.len();
        if la == 0 {
            return lb;
        }
        if lb == 0 {
            return la;
        }

        let cols = lb + 1;
        if self.prev2.len() < cols {
            self.prev2.resize(cols, 0);
            self.prev1.resize(cols, 0);
            self.curr.resize(cols, 0);
        }

        for j in 0..=lb {
            self.prev1[j] = j;
        }
        let mut prev1_min = 0usize;

        for i in 1..=la {
            self.curr[0] = i;
            let mut curr_min = i;
            let ai = self.a_u16[i - 1];
            for j in 1..=lb {
                let bj = self.b_u16[j - 1];
                let cost = usize::from(ai != bj);
                let mut val = (self.prev1[j] + 1)
                    .min(self.curr[j - 1] + 1)
                    .min(self.prev1[j - 1] + cost);
                if i > 1 && j > 1 && ai == self.b_u16[j - 2] && self.a_u16[i - 2] == bj {
                    val = val.min(self.prev2[j - 2] + 1);
                }
                self.curr[j] = val;
                if val < curr_min {
                    curr_min = val;
                }
            }
            if prev1_min > 2 && curr_min > 2 {
                return 3;
            }
            prev1_min = curr_min;
            std::mem::swap(&mut self.prev2, &mut self.prev1);
            std::mem::swap(&mut self.prev1, &mut self.curr);
        }

        self.prev1[lb]
    }
}

#[inline]
fn is_plural_pair(short: &str, long: &str) -> bool {
    long.len() == short.len() + 1 && long.ends_with('s') && long.starts_with(short)
}

#[inline]
fn has_exact_whole_word_in_ranges(qt: &str, qt_utf16_len: usize, buf: &str, ranges: &[(usize, usize)]) -> bool {
    let can_strip_s = qt.ends_with('s') && qt_utf16_len > 3;
    let stripped = if can_strip_s { &qt[..qt.len() - 1] } else { "" };

    for &(s, e) in ranges {
        let t = &buf[s..e];
        if t == qt || is_plural_pair(qt, t) || (can_strip_s && t == stripped) {
            return true;
        }
    }
    false
}

fn best_token_match_score_ranges(
    query_token: &str,
    qt_utf16_len: usize,
    buf: &str,
    ranges: &[(usize, usize)],
    dl: &mut DlScratch,
) -> f64 {
    let mut best = 0.0_f64;
    for &(s, e) in ranges {
        let ft = &buf[s..e];
        if ft == query_token {
            return 1.0;
        }
        if is_plural_pair(query_token, ft) || is_plural_pair(ft, query_token) {
            if 0.96 > best {
                best = 0.96;
            }
            continue;
        }
        if ft.starts_with(query_token) {
            let ft_len = utf16_len(ft);
            let ratio = (qt_utf16_len as f64) / (ft_len as f64);
            let sc = 0.45 + 0.4 * ratio;
            if sc > best {
                best = sc;
            }
            continue;
        }
        if qt_utf16_len >= 4 {
            let ft_len = utf16_len(ft);
            if qt_utf16_len.abs_diff(ft_len) <= 2 {
                let dist = dl.distance_bounded2(query_token, ft);
                if dist == 1 {
                    if 0.82 > best {
                        best = 0.82;
                    }
                } else if dist == 2 && qt_utf16_len >= 5 && 0.58 > best {
                    best = 0.58;
                }
            }
        }
    }
    best
}

struct QueryPrecomp<'a> {
    tokens: &'a [&'a str],
    token_utf16_lens: Vec<usize>,
    token_set: HashSet<&'a str>,
    query_norm: String,
    query_norm_space: String,
    query_norm_comma: String,
    region_upper: Option<String>,
}

impl<'a> QueryPrecomp<'a> {
    fn new(tokens: &'a [&'a str], region: Option<&str>) -> Self {
        let query_norm = tokens.join(" ");
        let mut query_norm_space = String::with_capacity(query_norm.len() + 1);
        query_norm_space.push_str(&query_norm);
        query_norm_space.push(' ');

        let mut query_norm_comma = String::with_capacity(query_norm.len() + 1);
        query_norm_comma.push_str(&query_norm);
        query_norm_comma.push(',');

        let token_utf16_lens = tokens.iter().map(|t| utf16_len(t)).collect();
        let token_set: HashSet<&str> = tokens.iter().copied().collect();
        let region_upper = region
            .filter(|r| !r.is_empty())
            .map(|r| r.trim().to_uppercase());

        Self {
            tokens,
            token_utf16_lens,
            token_set,
            query_norm,
            query_norm_space,
            query_norm_comma,
            region_upper,
        }
    }
}

struct ScoreScratch {
    name_norm: String,
    name_token_ranges: Vec<(usize, usize)>,
    brand_norm: String,
    brand_token_ranges: Vec<(usize, usize)>,
    alias_buf: String,
    alias_tmp: String,
    alias_part_ranges: Vec<(usize, usize)>,
    alias_token_ranges: Vec<(usize, usize)>,
    alias_part_token_spans: Vec<(usize, usize)>, // (start_idx, end_idx) into alias_token_ranges
    dl: DlScratch,
}

impl ScoreScratch {
    fn new() -> Self {
        Self {
            name_norm: String::with_capacity(128),
            name_token_ranges: Vec::with_capacity(24),
            brand_norm: String::with_capacity(64),
            brand_token_ranges: Vec::with_capacity(12),
            alias_buf: String::with_capacity(256),
            alias_tmp: String::with_capacity(64),
            alias_part_ranges: Vec::with_capacity(16),
            alias_token_ranges: Vec::with_capacity(48),
            alias_part_token_spans: Vec::with_capacity(16),
            dl: DlScratch::new(),
        }
    }
}

#[inline]
fn starts_with_lowercase_prefix(raw: &str, lower_prefix: &str) -> bool {
    if raw.is_ascii() && lower_prefix.is_ascii() {
        let rb = raw.as_bytes();
        let pb = lower_prefix.as_bytes();
        if rb.len() < pb.len() {
            return false;
        }
        return rb[..pb.len()]
            .iter()
            .zip(pb.iter())
            .all(|(&r, &p)| r.to_ascii_lowercase() == p);
    }
    raw.to_lowercase().starts_with(lower_prefix)
}

#[inline]
fn eq_ignore_ascii_or_unicode_upper(row_region: &str, query_region_upper: &str) -> bool {
    if row_region.is_ascii() && query_region_upper.is_ascii() {
        return row_region.eq_ignore_ascii_case(query_region_upper);
    }
    row_region.to_uppercase() == query_region_upper
}

#[allow(clippy::too_many_arguments)]
fn score_candidate_fields(
    bm25: f64,
    name: &str,
    brand: &str,
    aliases: &str,
    region: &str,
    accuracy_tier: f64,
    search_rank: f64,
    q: &QueryPrecomp<'_>,
    scratch: &mut ScoreScratch,
) -> f64 {
    normalize_for_scoring_into(name, &mut scratch.name_norm, &mut scratch.name_token_ranges);
    normalize_for_scoring_into(brand, &mut scratch.brand_norm, &mut scratch.brand_token_ranges);

    scratch.alias_buf.clear();
    scratch.alias_part_ranges.clear();
    scratch.alias_token_ranges.clear();
    scratch.alias_part_token_spans.clear();

    if !aliases.is_empty() {
        for part in aliases.split('|') {
            normalize_for_scoring_str(part, &mut scratch.alias_tmp);
            if !scratch.alias_tmp.is_empty() {
                let base = scratch.alias_buf.len();
                scratch.alias_buf.push_str(&scratch.alias_tmp);
                let end = scratch.alias_buf.len();
                scratch.alias_part_ranges.push((base, end));

                let tok_span_start = scratch.alias_token_ranges.len();
                let mut offset = base;
                for tok in scratch.alias_tmp.split(' ') {
                    let tlen = tok.len();
                    scratch.alias_token_ranges.push((offset, offset + tlen));
                    offset += tlen + 1;
                }
                let tok_span_end = scratch.alias_token_ranges.len();
                scratch
                    .alias_part_token_spans
                    .push((tok_span_start, tok_span_end));
            }
        }
    }

    let mut score = js_min(js_max(-bm25, 0.0), 40.0);

    let all_query_tokens_exact_in_name = !q.tokens.is_empty()
        && q.tokens.iter().enumerate().all(|(idx, &qt)| {
            has_exact_whole_word_in_ranges(
                qt,
                q.token_utf16_lens[idx],
                &scratch.name_norm,
                &scratch.name_token_ranges,
            )
        });

    let mut best_alias_precision = 0.0_f64;
    if !q.tokens.is_empty() && !scratch.alias_part_token_spans.is_empty() {
        for &(ts, te) in &scratch.alias_part_token_spans {
            let a_ranges = &scratch.alias_token_ranges[ts..te];
            let all_match = q.tokens.iter().enumerate().all(|(idx, &qt)| {
                has_exact_whole_word_in_ranges(
                    qt,
                    q.token_utf16_lens[idx],
                    &scratch.alias_buf,
                    a_ranges,
                )
            });
            if all_match {
                let precision =
                    1.0_f64.min((q.tokens.len() as f64) / (a_ranges.len().max(1) as f64));
                if precision > best_alias_precision {
                    best_alias_precision = precision;
                }
            }
        }
    }

    // Exact name / alias / prefix boosts
    if scratch.name_norm == q.query_norm {
        score += 140.0;
    } else if scratch
        .alias_part_ranges
        .iter()
        .any(|&(s, e)| &scratch.alias_buf[s..e] == q.query_norm)
    {
        score += 105.0;
    } else if best_alias_precision > 0.0 && !all_query_tokens_exact_in_name {
        score += 25.0 + 65.0 * best_alias_precision;
    } else if all_query_tokens_exact_in_name {
        let name_precision = 1.0_f64
            .min((q.tokens.len() as f64) / (scratch.name_token_ranges.len().max(1) as f64));
        let alias_bonus = if best_alias_precision > 0.0 {
            25.0 + 65.0 * best_alias_precision
        } else {
            0.0
        };
        score += js_max(25.0 + 50.0 * name_precision, alias_bonus);

        let first_name_tok = scratch
            .name_token_ranges
            .first()
            .map(|&(s, e)| &scratch.name_norm[s..e]);

        if scratch.name_norm.starts_with(&q.query_norm_space)
            || starts_with_lowercase_prefix(name, &q.query_norm_comma)
            || (q.tokens.len() == 1
                && matches!(
                    first_name_tok,
                    Some(t) if t == q.tokens[0] || is_plural_pair(q.tokens[0], t)
                ))
        {
            score += 20.0;
        }
        if q.tokens.len() == 1
            && scratch
                .name_token_ranges
                .iter()
                .any(|&(s, e)| &scratch.name_norm[s..e] == "whole")
        {
            score += 35.0;
        }
    } else if scratch.name_norm.starts_with(&q.query_norm) {
        score += 18.0;
    }

    // Penalize subpart / derivative foods unless user asked for them
    for &(s, e) in &scratch.name_token_ranges {
        let nt = &scratch.name_norm[s..e];
        if is_subpart_penalty_token(nt) && !q.token_set.contains(nt) {
            score -= 32.0;
        }
    }

    // Token coverage + fuzzy match score
    let mut matched_count: usize = 0;
    let mut token_score_sum = 0.0_f64;
    for (idx, &qt) in q.tokens.iter().enumerate() {
        let qt_len = q.token_utf16_lens[idx];
        let in_name = best_token_match_score_ranges(
            qt,
            qt_len,
            &scratch.name_norm,
            &scratch.name_token_ranges,
            &mut scratch.dl,
        );
        let in_alias = best_token_match_score_ranges(
            qt,
            qt_len,
            &scratch.alias_buf,
            &scratch.alias_token_ranges,
            &mut scratch.dl,
        ) * 0.9;
        let in_brand = best_token_match_score_ranges(
            qt,
            qt_len,
            &scratch.brand_norm,
            &scratch.brand_token_ranges,
            &mut scratch.dl,
        ) * 0.75;
        let best = js_max(js_max(in_name, in_alias), in_brand);
        token_score_sum += best;
        if best >= 0.55 {
            matched_count += 1;
        }
    }

    let coverage_ratio = if !q.tokens.is_empty() {
        (matched_count as f64) / (q.tokens.len() as f64)
    } else {
        0.0
    };
    score += token_score_sum * 28.0;
    score += coverage_ratio * 30.0;
    if matched_count == q.tokens.len() && !q.tokens.is_empty() {
        score += 25.0;
    }

    // Accuracy tier bonus
    if accuracy_tier == 1.0 {
        score += 24.0;
    } else if accuracy_tier == 2.0 {
        score += 14.0;
    } else if accuracy_tier == 3.0 {
        score += 6.0;
    }

    // Search rank contribution
    score += js_min(js_max(search_rank, 0.0), 100.0) * 0.35;

    // Optional regional boost
    if let Some(ref req_region) = q.region_upper {
        if eq_ignore_ascii_or_unicode_upper(region, req_region) {
            score += 14.0;
        }
    }

    // Mild conciseness tie-breaker
    let name_len_f = (utf16_len(name).min(90)) as f64;
    score -= name_len_f * 0.08;

    score
}

#[inline]
fn js_sort_diff(diff: f64) -> Ordering {
    if diff < 0.0 {
        Ordering::Less
    } else if diff > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

struct ScoredItem {
    index: u32,
    score: f64,
    accuracy_tier: f64,
    search_rank: f64,
    name_utf16_len: usize,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_ascii_and_unicode_diacritics() {
        let mut out = String::new();
        let mut ranges = Vec::new();

        normalize_for_scoring_into("Crème Brûlée, Fresh!", &mut out, &mut ranges);
        assert_eq!(out, "creme brulee fresh");
        let toks: Vec<&str> = ranges.iter().map(|&(s, e)| &out[s..e]).collect();
        assert_eq!(toks, vec!["creme", "brulee", "fresh"]);

        normalize_for_scoring_into("  Ben & Jerry's  ", &mut out, &mut ranges);
        assert_eq!(out, "ben jerry s");
    }

    #[test]
    fn bounded_damerau_levenshtein_matches_transpositions_and_cutoff() {
        let mut dl = DlScratch::new();
        assert_eq!(dl.distance_bounded2("chiken", "chicken"), 1);
        assert_eq!(dl.distance_bounded2("brest", "breast"), 1);
        assert_eq!(dl.distance_bounded2("ab", "ba"), 1);
        assert_eq!(dl.distance_bounded2("strawbery", "strawberry"), 1);
        assert_eq!(dl.distance_bounded2("abcdef", "uvwxyz"), 3);
    }

    #[test]
    fn rejects_malformed_binary_input() {
        STATE.with(|cell| {
            let mut st = cell.borrow_mut();
            st.in_buf.clear();
            st.in_buf.extend_from_slice(&[1, 2]);
        });
        assert_eq!(rank_candidates_bin(2), u32::MAX);
    }
}
