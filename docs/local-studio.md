# Local manual creative studio

Reference inspection November24,2026: https://ecom-ai.org/smart/new has campaign selection, destination URL, media upload, AI/manual copy and review before launch. https://ecom-ai.org/studio shows a product-brief entry followed by analysis/copy/UGC/creative progress. No Start, generation, upload or launch was used in the reference account, so generated-stage behavior is not verified.

This build implements a small local manual workspace, not generation parity. Ads now lets a merchant create a separate brief, not a catalog product: name, description, optional price, audience, offer and notes. The fields are merchant claims for review, not verified catalog facts. It stores no image, audio or video. Product editing is untouched.

Four stages produce deterministic string templates only: product summary, ad/voice text, UGC filming notes and image brief. There is no provider call, model inference, image analysis, audio, video, generated image, point charge, customer message or campaign launch. Existing saved studio prompts are still for a future generation pipeline, not silently executed by these fixed templates.

Each stage needs the prior saved stage approved. Merchants can edit, save and approve the stored text. Changing a stage clears its approval and downstream outputs/approvals. Saving a brief clears all outputs. Expected-version checks prevent lost updates. Approval is internal review, not platform permission or shopper consent. After all four approvals, merchants can download a plain UTF-8 text file. Unsaved changes block export. No external account is connected or affected.

All routes check ads permission and signed tenant membership/RLS. The list shows latest50 briefs, not complete history. No deletion yet. Cross-account responses and logout invalidate display work. The interface currently focuses on Arabic; fuller localization, media, real model pipeline, editable campaign group review and publishing remain gaps.
