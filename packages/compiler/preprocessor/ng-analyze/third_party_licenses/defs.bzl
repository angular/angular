"""Third-party license notices for the crates linked into a Rust target."""

# Tags `crate_universe` puts on every target it generates for a crate.
_CRATE_UNIVERSE_TAG = "cargo-bazel"
_CRATE_NAME_TAG_PREFIX = "crate-name="

# The attributes along which crates are discovered, starting from a `wasm-bindgen` target:
#   - `wasm_file`: `rust_wasm_bindgen` to the WebAssembly crate.
#   - `target`: `optimized_wasm_crate` to the `cdylib` it wraps.
#   - `deps`: a crate to the crates that are linked with it.
#
# `proc_macro_deps` is left out on purpose: procedural macros run in the compiler and are not
# linked into the binary.
_PROPAGATED_ATTRS = [
    "wasm_file",
    "target",
    "deps",
]

# Rules whose targets only take part in the build. A crate lists its build script in `deps`, so
# these are matched by kind: nothing is collected from such a target or from what it depends on.
_BUILD_TIME_RULE_KINDS = [
    "cargo_build_script",
    "rust_proc_macro",
]

# The rule `crate_universe` generates for the library of a crate, which is the target that carries
# the crate's manifest.
_CRATE_LIBRARY_RULE_KIND = "rust_library"

# Lowercase name prefixes of the files in a crate's root directory that are passed to the
# renderer. `render.mjs` decides which of them are license texts and which are notices.
_NOTICE_FILE_PREFIXES = (
    "license",
    "licence",
    "copying",
    "unlicense",
    "notice",
    "copyright",
)

_RUST_TOOLCHAIN_TYPE = Label("@rules_rust//rust:toolchain_type")

# The file of a Rust release with the license of its standard library and the notices of the
# third-party code in it. `rules_rust` does not provide it: `//tools/bazel/patches:rules_rust.patch`
# adds it to the files of the compiler, which is where the rule below finds it.
_RUST_STD_NOTICES = "COPYRIGHT-library.html"

CrateLicenseFilesInfo = provider(
    doc = "The manifests and license files of the third-party crates linked into a target.",
    fields = {
        "crates": (
            "A depset of structs with the crate's `name` and `version`, its `manifest` " +
            "(the `Cargo.toml` file) and its `license_files` (a tuple of files)."
        ),
    },
)

def _targets_of(value):
    """Returns the targets an attribute value holds.

    A label attribute behind a transition holds a list of targets instead of a single one.

    Args:
      value: The value of a rule attribute, or `None` when the rule does not have it.

    Returns:
      A list of targets, which is empty when the attribute does not hold any.
    """
    if type(value) == "Target":
        return [value]
    if type(value) == "list":
        return [item for item in value if type(item) == "Target"]
    if type(value) == "dict":
        return [item for item in value.keys() if type(item) == "Target"]
    return []

def _crate_name(tags):
    for tag in tags:
        if tag.startswith(_CRATE_NAME_TAG_PREFIX):
            return tag[len(_CRATE_NAME_TAG_PREFIX):]
    return None

def _is_crate_root_file(file):
    return file.is_source and "/" not in file.owner.name

def _collect_crate_license_files_impl(target, ctx):
    if ctx.rule.kind in _BUILD_TIME_RULE_KINDS:
        return [CrateLicenseFilesInfo(crates = depset())]

    transitive = []
    for attr_name in _PROPAGATED_ATTRS:
        for dep in _targets_of(getattr(ctx.rule.attr, attr_name, None)):
            if CrateLicenseFilesInfo in dep:
                transitive.append(dep[CrateLicenseFilesInfo].crates)

    direct = []
    tags = getattr(ctx.rule.attr, "tags", [])
    if _CRATE_UNIVERSE_TAG in tags:
        # `crate_universe` globs every file of the crate into `compile_data`, which is how the
        # manifest and the license files are reachable without changing how crates are generated.
        manifest = None
        license_files = []
        for file in getattr(ctx.rule.files, "compile_data", []):
            if not _is_crate_root_file(file):
                continue
            if file.basename == "Cargo.toml":
                manifest = file
            elif file.basename.lower().startswith(_NOTICE_FILE_PREFIXES):
                license_files.append(file)

        # Only the library target of a crate carries its manifest.
        name = _crate_name(tags)
        if name and manifest:
            direct.append(struct(
                name = name,
                version = getattr(ctx.rule.attr, "version", ""),
                manifest = manifest,
                license_files = tuple(sorted(license_files, key = lambda file: file.path)),
            ))
        elif ctx.rule.kind == _CRATE_LIBRARY_RULE_KIND:
            fail(
                "crate_universe target %s is missing %s in its metadata/compile_data" % (
                    target.label,
                    "a Cargo.toml" if name else "a %s tag" % _CRATE_NAME_TAG_PREFIX,
                ),
            )

    return [CrateLicenseFilesInfo(crates = depset(direct, transitive = transitive))]

_collect_crate_license_files = aspect(
    doc = "Collects the manifest and license files of every `crate_universe` crate linked into a target.",
    implementation = _collect_crate_license_files_impl,
    attr_aspects = _PROPAGATED_ATTRS,
)

def _rust_std_notices(ctx):
    """Returns the notices file of the standard library of the Rust toolchain in use.

    This is the toolchain of the configuration the rule is built in, not the one `target` is
    compiled with. Both are the same Rust release, which is what the file depends on.

    Args:
      ctx: The context of a rule that uses the Rust toolchain.

    Returns:
      The `File` with the notices.
    """
    rustc_lib = ctx.toolchains[_RUST_TOOLCHAIN_TYPE].rustc_lib
    notices = [
        file
        for file in (rustc_lib.to_list() if rustc_lib else [])
        if file.basename == _RUST_STD_NOTICES
    ]
    if len(notices) != 1:
        fail((
            "Expected one %s among the files of the Rust toolchain but found %d. " +
            "//tools/bazel/patches:rules_rust.patch adds the file to the toolchain."
        ) % (_RUST_STD_NOTICES, len(notices)))
    return notices[0]

def _rust_third_party_licenses_impl(ctx):
    # A crate that is reached along several paths is listed once.
    crates = {}
    for crate in ctx.attr.target[CrateLicenseFilesInfo].crates.to_list():
        crates.setdefault((crate.name, crate.version), crate)
    if not crates:
        fail("No crate_universe crates found when traversing %s" % ctx.attr.target.label)

    inputs = [ctx.file.config] + ctx.files.fallback_license_texts
    entries = []
    for key in sorted(crates.keys()):
        crate = crates[key]
        inputs.append(crate.manifest)
        inputs.extend(crate.license_files)
        entries.append({
            "licenseFiles": [file.path for file in crate.license_files],
            "manifest": crate.manifest.path,
            "name": crate.name,
            "version": crate.version,
        })

    crates_json = ctx.actions.declare_file(ctx.label.name + ".crates.json")
    ctx.actions.write(crates_json, json.encode_indent(entries, indent = "  ") + "\n")
    inputs.append(crates_json)

    args = ctx.actions.args()
    args.add("--crates", crates_json)
    args.add("--config", ctx.file.config)
    args.add("--subject", ctx.attr.subject)
    args.add("--out", ctx.outputs.out)
    args.add_all(ctx.files.fallback_license_texts, before_each = "--text")

    outputs = [ctx.outputs.out]
    if ctx.outputs.rust_std_notices_out:
        rust_std_notices = _rust_std_notices(ctx)
        inputs.append(rust_std_notices)
        outputs.append(ctx.outputs.rust_std_notices_out)
        args.add("--rust-std-notices", rust_std_notices)
        args.add("--rust-std-notices-out", ctx.outputs.rust_std_notices_out)

    ctx.actions.run(
        executable = ctx.executable._renderer,
        arguments = [args],
        inputs = inputs,
        outputs = outputs,
        env = {
            # The renderer is given paths relative to the execution root, most of them to source
            # files of external repositories, so it must not change into the output tree.
            "BAZEL_BINDIR": ".",
        },
        mnemonic = "RustThirdPartyLicenses",
        progress_message = "Rendering third-party license notices for %{label}",
    )

    return [DefaultInfo(files = depset(outputs))]

rust_third_party_licenses = rule(
    doc = """\
Writes the license notices of the third-party crates linked into a Rust target.

The crates are the `crate_universe` crates that `target` links. Procedural macros, build scripts
and their dependencies only take part in the build and are left out. Each crate is used under the
most-preferred alternative of its declared license according to `config`'s `allowedLicenses` order
that has a license text available, and the build fails when a crate has none or its license text
cannot be found.

The Rust standard library is linked into the target as well but is not such a crate. Its notices
are a file of the Rust release, which `rust_std_notices_out` copies next to the notices file.
""",
    implementation = _rust_third_party_licenses_impl,
    toolchains = [_RUST_TOOLCHAIN_TYPE],
    attrs = {
        "config": attr.label(
            doc = "JSON file with the allowed licenses, in order of preference, and per-crate overrides.",
            default = Label(":config.json"),
            allow_single_file = [".json"],
        ),
        "fallback_license_texts": attr.label_list(
            doc = "License texts for crates that are published without one, referred to by file name in `config`.",
            default = [Label(":fallback_license_texts")],
            allow_files = True,
        ),
        "out": attr.output(
            doc = "The notices file to write.",
            mandatory = True,
        ),
        "rust_std_notices_out": attr.output(
            doc = (
                "Where to copy the notices of the Rust standard library, which `out` then refers " +
                "to by file name. Without it, `out` only says that the standard library is not listed."
            ),
        ),
        "subject": attr.string(
            doc = "What the notices are for, as stated at the top of the file.",
            mandatory = True,
        ),
        "target": attr.label(
            doc = "The Rust target, or the `rust_wasm_bindgen` target generated from it.",
            mandatory = True,
            aspects = [_collect_crate_license_files],
        ),
        "_renderer": attr.label(
            default = Label(":render"),
            executable = True,
            cfg = "exec",
        ),
    },
)
