# PR review: Make checkout retries safe

**Sample review** · `checkout-api` · PR #184 · **Request changes**

The PR adds an idempotency key to `POST /checkout` so customers can retry after a timeout. It handles sequential retries, but two requests arriving at the same time can still submit two payment attempts.

**Try it:** Click a line number beside a finding below and Shift-click another to select a range. Choose **Copy link** from the document’s **⋯** menu in the sidebar, then open the link in another tab to jump to that passage. This works for a teammate’s notes or a design spec just as it does for an agent’s review.

## Findings

### 1. Blocker: Reserve the key before charging

In `src/checkout/submit.ts:72–89`, the handler checks for a completed attempt, calls the payment provider, then saves the result. Two requests can both get past the check before either saves. Reserve the key with a unique database constraint before calling the provider, and reuse that same key at the provider so a retry after an interrupted write can recover the original result.

### 2. Follow-up: Reject a reused key when the cart changes

In `src/checkout/replay.ts:31–42`, the replay path returns the first result without comparing the cart or currency. Store a fingerprint of the original request and return `409 Conflict` if a client reuses the key with different checkout details.

## Before merging

- Send two concurrent requests with the same key and assert that the payment provider receives one charge.
- Simulate a timeout after the provider accepts the charge and confirm the retry returns the original result.
- Retry with the same key but a different currency and expect `409 Conflict`.

## Same shelf in Browser & Obsidian

You’re using **DocShelf Web** now. Open the [sample HTML report](project-review.html) from this shelf to see how a report keeps its own layout, or use the [README](../../README.md) to install DocShelf for Obsidian. The desktop plugin can read the same shelf and edit registered Markdown in place.

**HTML report screenshots:** DocShelf Web on the left, DocShelf for Obsidian on the right.

![The same HTML report in DocShelf Web (left) and DocShelf for Obsidian (right)](../../public/docshelf-html-comparison.svg)

**DocShelf for Obsidian screenshot:** Select Markdown source lines, then reference them in a terminal conversation.

![DocShelf for Obsidian with Markdown source lines selected and a terminal prompt referencing them](../../public/docshelf-feedback.png)
