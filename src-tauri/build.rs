fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin(
                "picker",
                tauri_build::InlinedPlugin::new()
                    .commands(&[
                        "pick_videos",
                        "list_players",
                        "open_with_player",
                        "pickVideos",
                        "listPlayers",
                        "openWithPlayer",
                    ])
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            )
            .plugin(
                "thumbnail",
                // Keep the native bridge ACL-protected. Only Rust invokes `generate`;
                // do not grant any WebView the ability to pass a raw file descriptor.
                tauri_build::InlinedPlugin::new().commands(&["generate"]),
            )
            .plugin(
                "biometric",
                tauri_build::InlinedPlugin::new()
                    .commands(&["status", "enable", "unlock", "disable"])
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            ),
    )
    .expect("failed to run tauri-build");
}
