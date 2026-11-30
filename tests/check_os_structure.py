    build_workflow = read(".github/workflows/makecode-build.yml")
    require(
        "PXT_COMPILE_SWITCHES: csv---mbcodal" in build_workflow,
        "The V2-only OS must compile the CODAL variant, not the V1 DAL variant",
    )
    require("cancel-in-progress: true" in build_workflow, "Superseded MakeCode builds should be cancelled")
    require("Upload BBC micro:bit V2 firmware" in build_workflow, "V2 firmware artifact upload is missing")
    require("built/mbcodal-binary.hex" in build_workflow, "The artifact must be the V2 CODAL binary")
