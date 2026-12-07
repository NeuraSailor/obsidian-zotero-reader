// Unit tests for the anchor layer's pure text logic (no DOM needed).
// Run via `npm test` (Node strips the types of anchor.ts on import).
import assert from "node:assert/strict";
import { test } from "node:test";

import {
    flattenWhitespace,
    generateObjectKey,
    lcsSubstring,
    locateFragment,
    sortIndexFor,
} from "../src/markdown/anchor.ts";

const frag = (text, offset = 0) => ({ text, offset });

test("lcsSubstring finds the longest common run in both strings", () => {
    assert.deepEqual(lcsSubstring("abcdXYZefg", "00XYZ00"), {
        length: 3,
        indexInA: 4,
        indexInB: 2,
    });
    assert.equal(lcsSubstring("abc", "xyz").length, 0);
    assert.equal(lcsSubstring("", "xyz").length, 0);
});

test("flattenWhitespace drops whitespace and maps indices back", () => {
    const { flat, map } = flattenWhitespace("ab c\n\nd");
    assert.equal(flat, "abcd");
    assert.deepEqual(map, [0, 1, 3, 6]);
    assert.deepEqual(flattenWhitespace(""), { flat: "", map: [] });
});

test("locateFragment: exact match, the occurrence nearest the stored offset", () => {
    const text = "重复 重复 重复";
    assert.deepEqual(locateFragment(text, frag("重复", 4)), { start: 3, end: 5 });
    assert.deepEqual(locateFragment(text, frag("重复", 0)), { start: 0, end: 2 });
    assert.equal(locateFragment(text, frag("不存在")), null);
    assert.equal(locateFragment(text, frag("")), null);
});

test("locateFragment: whitespace-insensitive fallback (hard wraps, legacy quotes)", () => {
    // Section text has line breaks between blocks; the quote does not.
    const text = "第一行结尾\n第二行开头";
    const hit = locateFragment(text, frag("第一行结尾第二行开头", 0), false);
    assert.deepEqual(hit, { start: 0, end: text.length });
    // A quote that is itself wrapped matches continuous text.
    assert.deepEqual(
        locateFragment("甲乙丙丁戊", frag("甲乙\n丙丁", 0), false),
        { start: 0, end: 4 },
    );
});

test("locateFragment: no fuzzy match where it is not allowed", () => {
    const text = "这是一个非常重要的概念，需要牢记。";
    const quote = frag("这是一个非常重要的概念，需要记住。", 0);
    // Edited text only matches where the line hint points (allowFuzzy).
    assert.equal(locateFragment(text, quote, false), null);
    assert.ok(locateFragment(text, quote, true));
});

test("locateFragment: fuzzy match keeps the annotation's extent after an edit", () => {
    const text = "前文。这是一个非常重要的概念，需要牢记于心。后文。";
    const start = text.indexOf("这是");
    const quote = frag("这是一个非常重要的概念，需要铭记于心。", start);
    const hit = locateFragment(text, quote, true);
    assert.equal(hit.repaired, true);
    // The whole edited sentence is covered, not just the unchanged core.
    assert.equal(text.slice(hit.start, hit.end), "这是一个非常重要的概念，需要牢记于心。");
});

test("locateFragment: fuzzy match tolerates deleted and inserted characters", () => {
    const quote = frag("电机学是研究电能转换规律的一门学科", 0);
    // Two characters deleted in the middle of the quote: still the whole passage.
    let hit = locateFragment("电机学是研究电能规律的一门学科", quote, true);
    assert.equal(hit.repaired, true);
    assert.equal(
        "电机学是研究电能规律的一门学科".slice(hit.start, hit.end),
        "电机学是研究电能规律的一门学科",
    );
    // Four characters inserted near the start.
    const inserted = "电机学十分重要是研究电能转换规律的一门学科";
    hit = locateFragment(inserted, quote, true);
    assert.equal(inserted.slice(hit.start, hit.end), inserted);
    // The quote's first two characters deleted: the rest, from the text's start.
    const cut = "学研究电能转换规律的一门学科";
    hit = locateFragment(cut, quote, true);
    assert.equal(cut.slice(hit.start, hit.end), cut);
});

test("locateFragment: a fuzzy match ends cleanly where the quote was cut", () => {
    const quote = frag("本章介绍变压器的基本原理与等效电路", 0);
    // The last fifth of the quote was cut, and unrelated text follows.
    const text = "本章介绍变压器的基本原理。完全无关的其他内容在这里继续写下去。";
    const hit = locateFragment(text, quote, true);
    assert.equal(hit.repaired, true);
    assert.equal(text.slice(hit.start, hit.end), "本章介绍变压器的基本原理");
    // Most of the quote gone: no match, the annotation is simply unlocated.
    assert.equal(
        locateFragment(
            "本章介绍变压器。完全无关的其他内容在这里继续写下去继续写下去。",
            frag("本章介绍变压器的基本原理与等效电路分析方法", 0),
            true,
        ),
        null,
    );
});

test("locateFragment: a similar sibling passage is not the quote", () => {
    // The annotated item is gone; its neighbour shares most of its wording.
    assert.equal(
        locateFragment(
            "第二步：准备数据并标注。",
            frag("第一步：准备数据并清洗", 0),
            true,
        ),
        null,
    );
    // The same wording cut at a sentence boundary is a legitimate remnant.
    assert.ok(
        locateFragment(
            "本章先准备数据并清洗。",
            frag("本章先准备数据并清洗、标注。", 0),
            true,
        ),
    );
});

test("locateFragment: fuzzy matching needs a real common core", () => {
    assert.equal(locateFragment("甲乙丙丁", frag("戊己庚辛", 0), true), null);
    // Too short to be matched fuzzily at all.
    assert.equal(locateFragment("甲乙丙丁", frag("丁丙乙", 0), true), null);
    // Unrelated text around a shared four-character run is not a match.
    assert.equal(
        locateFragment("完全无关的内容甲乙丙丁之后还是无关的内容", frag("甲乙丙丁戊己庚辛壬癸", 0), true),
        null,
    );
});

test("locateFragment: a strong match keeps nearly all of the quote", () => {
    // With a line hint pointing at the section, most of the quote is enough.
    const quote = frag("本章介绍变压器的基本原理与等效电路", 0);
    const remnant = "本章介绍变压器的基本原理。完全无关的其他内容在这里继续写下去。";
    assert.equal(locateFragment(remnant, quote, true).repaired, true);
    // Without a hint (a second chance elsewhere) the same remnant is too little.
    assert.equal(locateFragment(remnant, quote, true, undefined, 0.9), null);
    // One edited character is.
    const edited = frag("外特性曲线描述了二次电压随负载电流变动的关系", 0);
    const text = "外特性曲线描述了二次电压随负载电流变化的关系，电压变化率是重要的性能指标。";
    const hit = locateFragment(text, edited, true, undefined, 0.9);
    assert.equal(hit.repaired, true);
    assert.equal(text.slice(hit.start, hit.end), "外特性曲线描述了二次电压随负载电流变化的关系");
});

test("sortIndexFor orders by line, then offset", () => {
    assert.ok(sortIndexFor(9, 300) < sortIndexFor(10, 2));
    assert.ok(sortIndexFor(10, 2) < sortIndexFor(10, 30));
    assert.equal(sortIndexFor(-1, -5), "000000|000000");
});

test("generateObjectKey is 8 uppercase hex characters", () => {
    assert.match(generateObjectKey(), /^[0-9A-F]{8}$/);
    assert.notEqual(generateObjectKey(), generateObjectKey());
});
