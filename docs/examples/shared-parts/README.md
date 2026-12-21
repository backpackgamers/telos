# Goals from shared parts

Two projects that share their team and their loop:

| File | What it is |
|---|---|
| `calculator.yaml`, `greeter.yaml` | The projects. Each has its own repo and test command |
| `shared/team.yaml` | Who plays `coder` and `reviewer`: the coder is defined there |
| `shared/reviewer.yaml` | The reviewer, in an agent file of its own |
| `shared/reviewer.md` | The reviewer's instructions, in their own file |
| `shared/build-and-review.yaml` | The loop: build, run the tests, review |
| `multiply.md`, `farewell.md` | The objectives: what each goal asks for |
| `make-apps.mjs` | Makes a small repo for each project, in `apps/` |

From this folder:

```sh
node make-apps.mjs

telos build multiply --project calculator.yaml --loop shared/build-and-review.yaml --team shared/team.yaml --objective multiply.md
telos build farewell --project greeter.yaml --loop shared/build-and-review.yaml --team shared/team.yaml --objective farewell.md

telos run multiply.yaml
telos run farewell.yaml
```

Compare `multiply.yaml` and `farewell.yaml`: the steps are the same, but `${test}` became
`node check.mjs` in one and `node --test` in the other.

Running them uses some Haiku tokens. The work ends up on a branch in the app's repo, and
`telos run` shows how to see and merge it. Git ignores the apps and these two goals.
