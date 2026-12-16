# Goals from shared parts

Two projects that share their agents and their loop:

| File | What it is |
|---|---|
| `calculator.yaml`, `greeter.yaml` | The projects. Each has its own repo and test command |
| `shared/agents.yaml` | Who `coder` and `reviewer` are |
| `shared/build-and-review.yaml` | The loop: build, run the tests, review |
| `make-apps.mjs` | Makes a small repo for each project, in `apps/` |

From this folder:

```sh
node make-apps.mjs

telos build multiply --project calculator.yaml --objective "Add a multiply(a, b) function."
telos build farewell --project greeter.yaml --objective "Add a goodbye(name) function that returns 'Goodbye, <name>!'."

telos run multiply.yaml
telos run farewell.yaml
```

Compare `multiply.yaml` and `farewell.yaml`: the steps are the same, but `${test}` became
`node check.mjs` in one and `node --test` in the other.

Running them uses some Haiku tokens. The work ends up on a branch in the app's repo, and
`telos run` shows how to see and merge it. Git ignores the apps and these two goals.
