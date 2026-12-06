{
  "targets": [{
    "target_name": "rd_input",
    "sources": ["src/rd_input.cc"],
    "include_dirs": ["<!@(node -p \"require('node-addon-api').include\")"],
    "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS", "NAPI_VERSION=8"],
    "conditions": [
      ["OS=='mac'", {
        "xcode_settings": { "OTHER_LDFLAGS": ["-framework ApplicationServices", "-framework CoreGraphics"], "MACOSX_DEPLOYMENT_TARGET": "11.0" }
      }],
      ["OS=='win'", { "libraries": ["user32.lib", "advapi32.lib"], "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 0 } } }]
    ]
  }]
}
