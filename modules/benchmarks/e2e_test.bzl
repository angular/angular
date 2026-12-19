load("//tools:defaults.bzl", "webdriver_test")

"""
  Macro that can be used to define a e2e test in `modules/benchmarks`. Targets created through
  this macro differentiate from a "benchmark_test" as they will run on CI and do not run
  with `@angular/benchpress`.
"""

def e2e_test(name, deps = [], server = None):
    webdriver_test(
        name = name,
        deps = deps,
        server = server,
    )
