"""Macro for the `ng-analyze` WebAssembly builds."""

load("@rules_rust//rust:defs.bzl", "rust_shared_library")
load("@rules_rust_wasm_bindgen//:defs.bzl", "rust_wasm_bindgen")
load(":optimized_wasm_crate.bzl", "optimized_wasm_crate")

def ng_analyze_wasm(name, srcs, deps, crate_name, crate_features = []):
    """Builds `ng-analyze` for wasm32 and generates its Node.js `wasm-bindgen` glue.

    Declares `<name>_lib` (the wasm32 shared library), `<name>_lib_opt` (the `opt`-transitioned
    wrapper), and `<name>` (the `wasm-bindgen` output). Every WebAssembly variant goes through this
    macro so that the variants differ only in the arguments below and their build settings cannot
    drift apart.

    Args:
      name: Name of the `wasm-bindgen` target. The shared library is named `<name>_lib` and its
        optimized wrapper `<name>_lib_opt`.
      srcs: Rust sources of the crate.
      deps: Crate dependencies. `wasm-bindgen` is added to these.
      crate_name: Rust crate name. It must be unique per variant within a package, since it
        names the compiled library.
      crate_features: Cargo features to enable.
    """
    lib_name = name + "_lib"
    opt_name = name + "_lib_opt"

    rust_shared_library(
        name = lib_name,
        srcs = srcs,
        crate_features = crate_features,
        crate_name = crate_name,
        crate_root = "src/lib.rs",
        edition = "2021",
        target_compatible_with = ["@platforms//cpu:wasm32"],
        deps = deps + ["@crates//:wasm-bindgen"],
    )

    optimized_wasm_crate(
        name = opt_name,
        # This wrapper forwards `TestCrateInfo` (required by `rust_wasm_bindgen.wasm_file`), so the
        # clippy/rustfmt aspects that `rust_wasm_bindgen` attaches would otherwise treat it as a Rust
        # crate. Note that those aspects do not propagate through `target` to `:<name>_lib`.
        tags = [
            "no_clippy",
            "no_rustfmt",
        ],
        target = ":" + lib_name,
        target_compatible_with = ["@platforms//cpu:wasm32"],
    )

    rust_wasm_bindgen(
        name = name,
        target = "nodejs",
        wasm_file = ":" + opt_name,
    )
