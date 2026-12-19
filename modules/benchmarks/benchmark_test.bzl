load("//tools:defaults.bzl", "webdriver_test")

"""
  Macro that can be used to define a benchmark test in `modules/benchmarks`.
"""

def benchmark_test(name, deps = [], server = None, tags = []):
    webdriver_test(
        name = name,
        deps = deps,
        server = server,
        # Benchmark targets should not run on CI by default.
        tags = tags + [
            "benchmark-test",
            "manual",
            "no-remote-exec",
        ],
        data = [
            "//modules:node_modules/@angular/benchpress",
            "//modules:node_modules/tslib",
        ],
        external = ["@angular/benchpress"],
    )
