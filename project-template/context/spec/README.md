# Capability specs (the Feature Map)

Each `claims.yaml` here lists what this project's software must do, one capability per claim:
`id`, `status` (the vocabulary in protocol §30), `statement`, `acceptance`
(given/when/then), `sources`, `conformance`, and `proof` (transcript | assertion | property | human).

- A **built** capability needs a test that asserts its behaviour, tagged `@covers <conformance-id>`.
  A tag over code that asserts nothing does not count.
- Name the capability ids a change touches in its commit and PR. The PR packet reads them.
- Retire a capability with `status: retired` and a reason; never delete the id.

These files are read by the SDK's Layer B claim tooling and by `sdk-verify`, which takes any
`*.statechart.json` placed beside them (protocol §37).
