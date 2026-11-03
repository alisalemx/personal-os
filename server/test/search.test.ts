import { describe, expect, it } from "vitest";
import { failureOutcome } from "../src/search";

// The error Cloudflare gives once a run has used up its outside requests, as Cloudflare words it.
const limit = new Error("Too many subrequests by single Worker invocation. To configure this limit, refer to https://developers.cloudflare.com/workers/wrangler/configuration/#limits");

describe("when indexing a file fails", () => {
	it("stops the run at Cloudflare's request limit without blaming the file", () => {
		expect(failureOutcome(limit, 5)).toEqual({ stop: true, count: false });
		expect(failureOutcome(limit.message, 1)).toEqual({ stop: true, count: false });
	});

	it("counts the limit against a file that had the whole run to itself, so it can't hold up the rest forever", () => {
		expect(failureOutcome(limit, 0)).toEqual({ stop: true, count: true });
	});

	it("counts any other failure and carries on with the next file", () => {
		expect(failureOutcome(new Error("Embedding model returned no vectors."), 5)).toEqual({ stop: false, count: true });
		expect(failureOutcome("boom", 0)).toEqual({ stop: false, count: true });
	});
});
