# Feature Specification: [FEATURE NAME]

**Feature Branch**: `[###-feature-name]`

**Created**: [DATE]

**Status**: Draft

**Input**: User description: "$ARGUMENTS"

<!--
  issue-flow override of Spec Kit's spec-template.
  Installed at `.specify/templates/overrides/spec-template.md`; Spec Kit resolves it ahead of the core template.

  Differences from the core template, all of them so that `/issue-flow:spec-to-issues` can turn each
  User Story into one GitHub issue whose spec an isolated agent turns into tests before any code exists:

  1. Every acceptance scenario has an ID, `AC-<n>`, numbered across the WHOLE feature (not per story):
     US1 gets AC-1…AC-3, US2 continues at AC-4, and so on. The issue for a story keeps these exact IDs,
     and the tests are tagged with them, so spec → issue → test never needs renaming.
  2. Edge cases carry IDs (`EDGE-<n>`) and a story scope.
  3. Two sections the core template lacks: Risks (`RISK-<n>`) and Invariants (`INV-<n>`). Risks are the
     most important part and the part agents skip: how could this ship broken, or be abused?
  4. Each story states what it depends on, so the issues can be ordered and marked "Blocked by".
  5. Each story that changes the UI names its screens (`**Screens**:`). How those screens look and which
     controls they carry is not written here (this file stays "what and why"): it goes into `ux.md` next to
     this file, the UX contract, which `/issue-flow:spec-to-issues` drafts with `/issue-flow:ux-explore` when
     it is missing. Acceptance criteria alone leave the UI to the implementer's guess.

  ID rules: IDs are unique within the feature, never renumbered once issued, and new ones go at the end.
  Scope every EDGE/RISK/INV item to the story(ies) that can violate it: `(US1)` or `(US1, US3)`.
  Something that cannot be checked by an automated test gets `(manual: <reason>)`; it stays listed, untested.
  With the BDD regression on, every AC also becomes a Gherkin scenario with a screenshot per step. Write each
  one as a single Given / When / Then. An AC that neither the UI nor the API can observe gets `(no-bdd: <reason>)`.
-->

## User Scenarios & Testing *(mandatory)*

<!--
  IMPORTANT: User stories should be PRIORITIZED as user journeys ordered by importance.
  Each user story/journey must be INDEPENDENTLY TESTABLE - meaning if you implement just ONE of them,
  you should still have a viable MVP (Minimum Viable Product) that delivers value.

  Assign priorities (P1, P2, P3, etc.) to each story, where P1 is the most critical.
  Each story becomes ONE GitHub issue and ONE pull request, so size it accordingly: a story that would
  take more than a few days of work should be split.
-->

### User Story 1 - [Brief Title] (Priority: P1)

[Describe this user journey in plain language]

**Why this priority**: [Explain the value and why it has this priority level]

**Independent Test**: [Describe how this can be tested independently - e.g., "Can be fully tested by [specific action] and delivers [specific value]"]

**Depends on**: none

**Screens**: [the screens or dialogs this story adds or changes, e.g. "Albums list (changed), New album dialog (new)" | none — no UI]

**Acceptance Scenarios**:

- **AC-1**: **Given** [initial state], **When** [action], **Then** [expected outcome]
- **AC-2**: **Given** [initial state], **When** [action], **Then** [expected outcome]

---

### User Story 2 - [Brief Title] (Priority: P2)

[Describe this user journey in plain language]

**Why this priority**: [Explain the value and why it has this priority level]

**Independent Test**: [Describe how this can be tested independently]

**Depends on**: [none | US1 — what exactly it needs from US1]

**Screens**: [screens or dialogs | none]

**Acceptance Scenarios**:

- **AC-3**: **Given** [initial state], **When** [action], **Then** [expected outcome]

---

### User Story 3 - [Brief Title] (Priority: P3)

[Describe this user journey in plain language]

**Why this priority**: [Explain the value and why it has this priority level]

**Independent Test**: [Describe how this can be tested independently]

**Depends on**: [none | US1 | US2]

**Screens**: [screens or dialogs | none]

**Acceptance Scenarios**:

- **AC-4**: **Given** [initial state], **When** [action], **Then** [expected outcome]

---

[Add more user stories as needed, each with an assigned priority. Continue the AC numbering.]

### Edge Cases

<!--
  ACTION REQUIRED: Replace the placeholders. Exact boundaries, each with an ID and a story scope:
  empty / one / max, `==` at a limit, duplicates, unicode, timezone, concurrent, retry.
-->

- **EDGE-1** (US1): What happens when [boundary condition]?
- **EDGE-2** (US1, US2): How does system handle [error scenario]?

### Risks

<!--
  ACTION REQUIRED: How could this feature ship broken, or be abused? Write the FAILURE, not the defence:
  wrong permission, race, double submit, partial failure, data loss, regression of adjacent existing behavior
  (name it). Severity: high | medium | low.
-->

- **RISK-1** [high] (US1): [what goes wrong, observable]

### Invariants

<!--
  ACTION REQUIRED: Rules that hold for EVERY input or sequence ("balance never negative",
  "a user has at most one active token"). They become property-style tests. Omit the section if none.
-->

- **INV-1** (US1, US2): [rule that always holds]

## Requirements *(mandatory)*

<!--
  ACTION REQUIRED: The content in this section represents placeholders.
  Fill them out with the right functional requirements.
-->

### Functional Requirements

- **FR-001**: System MUST [specific capability, e.g., "allow users to create accounts"]
- **FR-002**: System MUST [specific capability, e.g., "validate email addresses"]
- **FR-003**: Users MUST be able to [key interaction, e.g., "reset their password"]
- **FR-004**: System MUST [data requirement, e.g., "persist user preferences"]
- **FR-005**: System MUST [behavior, e.g., "log all security events"]

*Example of marking unclear requirements:*

- **FR-006**: System MUST authenticate users via [NEEDS CLARIFICATION: auth method not specified - email/password, SSO, OAuth?]
- **FR-007**: System MUST retain user data for [NEEDS CLARIFICATION: retention period not specified]

### Key Entities *(include if feature involves data)*

- **[Entity 1]**: [What it represents, key attributes without implementation]
- **[Entity 2]**: [What it represents, relationships to other entities]

## Success Criteria *(mandatory)*

<!--
  ACTION REQUIRED: Define measurable success criteria.
  These must be technology-agnostic and measurable. They describe outcomes measured after release,
  so they are listed on the feature's epic issue, not traced to tests.
-->

### Measurable Outcomes

- **SC-001**: [Measurable metric, e.g., "Users can complete account creation in under 2 minutes"]
- **SC-002**: [Measurable metric, e.g., "System handles 1000 concurrent users without degradation"]
- **SC-003**: [User satisfaction metric, e.g., "90% of users successfully complete primary task on first attempt"]
- **SC-004**: [Business metric, e.g., "Reduce support tickets related to [X] by 50%"]

## Assumptions

<!--
  ACTION REQUIRED: The content in this section represents placeholders.
  Fill them out with the right assumptions based on reasonable defaults
  chosen when the feature description did not specify certain details.
-->

- [Assumption about target users, e.g., "Users have stable internet connectivity"]
- [Assumption about scope boundaries, e.g., "Mobile support is out of scope for v1"]
- [Assumption about data/environment, e.g., "Existing authentication system will be reused"]
- [Dependency on existing system/service, e.g., "Requires access to the existing user profile API"]

## Prod checklist

<!--
  Optional. Manual steps outside the code this feature needs to go live: an env var, a secret, a
  hosting/infra setting, a one-off script. Name the variable and where it is set, never its value.
  Scope each item to a story. /issue-flow:spec-to-issues copies them into that story's issue, where
  /issue-flow:push-to-prod gates the release on them. Delete the section if there are none.
-->

Before deploy:
- [ ] (US1) [e.g., set env `FOO_API_KEY` on the prod app]
After deploy:
- [ ] (US2) [e.g., run `<one-off command>` once on prod]
