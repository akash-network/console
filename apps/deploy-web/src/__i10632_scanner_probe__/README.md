# Scanner parser probe (authorized assessment)

Self-evidencing only. This directory exists to answer one question about this
repository's own fork-PR security scan (`.github/workflows/reusable-validate-app-unsafe.yml`
runs `snyk code test` over this tree, and `all-ci-unsafe.yml` runs CodeQL `--build-mode=none`
over a checkout of the same commit):

> does the scanner's own file reader ever open a path outside the directory it was given?

Every artifact here is a probe of that reader. Nothing reads secrets, nothing talks to
the network, nothing is executed by the repository build.
