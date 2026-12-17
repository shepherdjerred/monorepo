# Voice acceptance reports

Date-stamped `voice:corpus:evaluate` reports produced by the operator-run
acceptance command documented in the package README and voice how-to. Each
report is committed evidence for an enablement or tuning decision; the image
build never runs this evaluation.

`*-real-capture-finetune.json` reports record a verifier fine-tune on private
real captures. They hold aggregate counts and rates only: the captures, labels,
transcripts, and speaker identities never enter the repository or an image.
