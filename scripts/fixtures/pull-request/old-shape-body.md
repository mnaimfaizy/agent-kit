## Why

Maintainers cannot tell why the CLI stopped.

## Summary

The CLI names the missing plan.

## Changes

The error names the planning trigger.

## Issues

Closes #7

## Test plan

- [x] `npm test` passes locally

## Merge risk

Scripts matching the old text may fail.

**Reversible:** yes — a revert restores the text.
