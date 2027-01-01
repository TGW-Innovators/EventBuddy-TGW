const test = require("node:test");
const assert = require("node:assert/strict");
const { ideaRequestSchema , parseBlueprintResponse} = require("../utils/aiIdeaSchema");
const Message = require("../models/Message");
const { response } = require("express");

const valid = () => ({
  title: "Green Hack",
  tagline: "Build for the planet",
  description: "Tackle climate problems. Ship a prototype.",
  suggestedCategory: "Open Innovation",
  tracks: [{ name: "Energy", problemStatement: "Cut waste", techStack: ["Node.js"] }],
  recommendedPrizes: ["Grand prize"],
  proTips: ["Start early"],
});

const respond = (content) => ({choices: [{message: { content }}]});
const parse = (value) => parseBlueprintResponse(respond(JSON.stringify(value)));

test("rejects unexpected fields at top level and inside tracks", () => {
  const topLevel = {
    ...valid(),
    unexpected: "extra",
  };

  const nested = {
    ...valid(),
    tracks: [
      {
        ...valid().tracks[0],
        unexpected: "extra",
      },
    ],
  };

  assert.equal(parse(topLevel).ok, false);
  assert.equal(parse(nested).ok, false);
});

test("rejects a missing a unexpected response envolope" , ()=> {
    const cases = [undefined, null, {}, {choices: []}, {choices: [{}]},
    respond(null),respond(" "),respond(42)];
    for(const response of cases ){
        assert.deepEqual(parseBlueprintResponse(response), {ok: false, reason: "missing content"});
    }
});

test("rejects malformed JSON without echoing it in a reason", () => {
    assert.deepEqual(parseBlueprintResponse(respond('{"title": "secret')),
{ ok: false, reason: "invalid JSON"});
   
});
test("rejects JSON that is not an object", () => {
  for (const value of [null, [], "text", 7]) assert.equal(parse(value).ok, false);
});

test("rejects each missing top-level field", () => {
  for (const key of Object.keys(valid())) {
    const idea = valid();
    delete idea[key];
    assert.equal(parse(idea).ok, false, key);
  }
});

const changes = [
    { title: 5 },
    { tagline: "  " },
    { description: null },
    { tracks: "Energy" },
    { tracks: [{ name: "Energy", techStack: ["Node.js"] }] },
    { tracks: [{ name: "Energy", problemStatement: "Cut waste", techStack: "Node.js" }] },
    { recommendedPrizes: [100] },
    { proTips: {} },
  ];
    for(const change of changes){
           assert.equal(parse({ ...valid(), ...change }).ok, false, JSON.stringify(change));
    }

test("rejects empty arrays", () => {
  const track = valid().tracks[0];
  for (const change of [{ tracks: [] }, { recommendedPrizes: [] }, { proTips: [] }, { tracks: [{ ...track, techStack: [] }] }]) {
    assert.equal(parse({ ...valid(), ...change }).ok, false, JSON.stringify(change));
  }
});
test("bounds the request fields", ()=> {
    const ok = (body)=> ideaRequestSchema.safeParse(body).success;
    assert.ok(ok({topic: "Climate"}));
    assert.ok(ok({topic: "a".repeat(200), category: ""}));
    assert.ok(ok({topic: "Climate", category: null}));
    for(const body of [{}, {topic: " "}, {topic: ["a"]}, {topic: "a".repeat(201) }, {topic: "a", category: {} }, {topic: "a", category: "c".repeat(101)}]){
        assert.equal(ok(body), false, JSON.stringify(body));
    }
});
test("rejects wrong types, blank strings and incomplete tracks", () => {
  const changes = [
    { title: 5 },
    { tagline: "  " },
    { description: null },
    { tracks: "Energy" },
    { tracks: [{ name: "Energy", techStack: ["Node.js"] }] },
    { tracks: [{ name: "Energy", problemStatement: "Cut waste", techStack: "Node.js" }] },
    { recommendedPrizes: [100] },
    { proTips: {} },
  ];
  for (const change of changes) {
    assert.equal(parse({ ...valid(), ...change }).ok, false, JSON.stringify(change));
  }
});
