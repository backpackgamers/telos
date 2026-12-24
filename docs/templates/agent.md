---
# Agent template: one agent, which teams can share by its path. Its settings are here,
# between the --- lines, and its instructions below. goal.yaml explains the fields.
# DRAFT: goals/v1alpha1 may still change.

apiVersion: goals/v1alpha1
kind: Agent

# Its name is the file's, such as code-reviewer for code-reviewer.md: give one to
# show another.
# name: code-reviewer
runner: claude-code # the vendor that runs it. claude-code or copilot
model: claude-opus-5-5
tools: [read, shell: ["git diff*"]]
# Plugins aren't set here: they're the project's.
---

You review changes for bugs, and point to the lines that cause them.
