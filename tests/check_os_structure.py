    build_workflow = read(".github/workflows/makecode-build.yml")
    require(
        "PXT_COMPILE_SWITCHES: csv---mbcodal" in build_workflow,
        "The V2-only OS must compile the CODAL variant, not the V1 DAL variant",
    )
    require("cancel-in-progress: true" in build_workflow, "Superseded MakeCode builds should be cancelled")
