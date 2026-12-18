"""Bazel transition rule for building optimized Rust WebAssembly libraries."""

load("@rules_rust//rust:defs.bzl", "rust_common")

_COMPILATION_MODE = "//command_line_option:compilation_mode"

def _optimized_wasm_transition_impl(settings, _attr):
    # An explicit debug build (`-c dbg`) keeps its unoptimized WASM. Everything else, including
    # the default `fastbuild`, is compiled as `opt`.
    if str(settings[_COMPILATION_MODE]) == "dbg":
        return {_COMPILATION_MODE: "dbg"}

    # `opt` makes `rules_rust` pass `opt-level=3`, `debuginfo=0` and `strip=debuginfo`. Only debug
    # info is stripped, which keeps the custom sections `wasm-bindgen` needs intact.
    #
    # ThinLTO and `-Copt-level=s` are intentionally not added on top: measured on the `ng-analyze`
    # WASM they saved only about 2% more (roughly 108 KB of 4.9 MB), and `s` favors size over
    # speed.
    return {_COMPILATION_MODE: "opt"}

_optimized_wasm_transition = transition(
    implementation = _optimized_wasm_transition_impl,
    inputs = [_COMPILATION_MODE],
    outputs = [_COMPILATION_MODE],
)

def _optimized_wasm_crate_impl(ctx):
    # `ctx.attr.target` is a 1-element list because of the outgoing transition.
    dep = ctx.attr.target[0]

    # `rules_rust` does not expose `CrateInfo` directly on `cdylib` targets; it is wrapped in
    # `TestCrateInfo`, which is also one of the providers `rust_wasm_bindgen.wasm_file` accepts.
    test_crate_info = dep[rust_common.test_crate_info]
    return [
        DefaultInfo(
            files = depset([test_crate_info.crate.output]),
            runfiles = dep[DefaultInfo].default_runfiles,
        ),
        test_crate_info,
    ]

optimized_wasm_crate = rule(
    doc = (
        "Transitions a Rust `cdylib` crate and its transitive WASM dependencies to " +
        "`compilation_mode=opt` without affecting native Rust targets or other Bazel rules. " +
        "Explicit `-c dbg` builds are left unoptimized."
    ),
    implementation = _optimized_wasm_crate_impl,
    attrs = {
        # Intentionally named `target` rather than `actual` or `crate` so `rust_analyzer_aspect`
        # (attached by `rust_wasm_bindgen`) does not treat this transitioned 1-element list as a
        # single `Target`.
        "target": attr.label(
            doc = "The Rust `cdylib` target to compile in the optimized configuration.",
            mandatory = True,
            providers = [rust_common.test_crate_info],
            cfg = _optimized_wasm_transition,
        ),
        "_allowlist_function_transition": attr.label(
            default = "@bazel_tools//tools/allowlists/function_transition_allowlist",
        ),
    },
)
