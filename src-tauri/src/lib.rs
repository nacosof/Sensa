mod application;
mod domain;
mod infrastructure;
mod state;

use application::commands::{
    add_memory, ask_memory, attach_memory_files, attach_memory_paths, capture_memory, chat_memory, clear_provider,
    copy_memory_files,
    clear_storage_settings, convert_audio_path, convert_document_path, convert_image_bytes, convert_image_path, convert_video_path, create_chat, create_memory_folder,
    delete_chat, delete_memory, delete_memory_file, delete_memory_files, detach_memory_files,
    get_active_provider, get_chat_messages, get_memory, get_settings, get_storage_location,
    get_storage_settings, list_chats, list_memory, list_memory_file_index, list_memory_files, list_provider_catalog,
    list_timeline,
    list_provider_models, list_providers, memory_graph, move_files_to_s3, move_memory_file, pick_audio_file, pick_document_file, pick_image_file, pick_video_file,
    pick_storage_folder, preview_audio_path, preview_document_path, preview_image_bytes, preview_image_path, preview_video_path,
    open_external_url, open_stored_file, prepare_chat_attachments, purge_memory_files, read_clipboard_text, read_stored_file, rename_memory, reorder_memory,
    write_clipboard,
    restore_memory_files,
    stored_file_src,
    save_converted_audio, save_converted_document, save_converted_image, save_converted_video, save_provider, save_storage_settings, set_active_provider, set_memory_pinned, set_model,
    set_preferences,
    set_storage_location, sync_memory, test_provider, test_storage_settings, update_memory_body,
    update_memory_tags,
};
use infrastructure::storage::{migrate_legacy_db, resolve_root, AppPaths};
use state::AppState;
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir().expect("app data dir");
            std::fs::create_dir_all(&data_dir).expect("create app data dir");
            let (storage_root, _) = resolve_root(&data_dir);
            let paths = AppPaths::ensure(storage_root.clone()).expect("create app storage dirs");
            migrate_legacy_db(&storage_root, &paths.db_path()).expect("migrate legacy database");
            let _ = app.asset_protocol_scope().allow_directory(&storage_root, true);
            let conn = infrastructure::sqlite::open(&paths.db_path()).expect("open sqlite database");
            if let Ok(undo_files) = infrastructure::sqlite::list_undo_files(&conn) {
                for (file_id, rel_path, _) in undo_files {
                    let _ = infrastructure::sqlite::delete_file(&conn, &file_id);
                    if !rel_path.is_empty() && !rel_path.starts_with("s3:") {
                        let _ = std::fs::remove_file(paths.attachments_dir().join(rel_path));
                    }
                }
            }
            app.manage(AppState {
                db: Mutex::new(conn),
                paths: Mutex::new(paths),
                default_root: data_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_model,
            set_preferences,
            get_storage_settings,
            save_storage_settings,
            test_storage_settings,
            clear_storage_settings,
            move_files_to_s3,
            get_storage_location,
            pick_storage_folder,
            pick_image_file,
            preview_image_path,
            preview_image_bytes,
            convert_image_path,
            convert_image_bytes,
            save_converted_image,
            pick_video_file,
            preview_video_path,
            convert_video_path,
            save_converted_video,
            pick_audio_file,
            preview_audio_path,
            convert_audio_path,
            save_converted_audio,
            pick_document_file,
            preview_document_path,
            convert_document_path,
            save_converted_document,
            set_storage_location,
            list_memory,
            list_timeline,
            add_memory,
            create_memory_folder,
            capture_memory,
            get_memory,
            delete_memory,
            rename_memory,
            set_memory_pinned,
            reorder_memory,
            update_memory_body,
            update_memory_tags,
            attach_memory_files,
            attach_memory_paths,
            copy_memory_files,
            delete_memory_file,
            delete_memory_files,
            detach_memory_files,
            restore_memory_files,
            purge_memory_files,
            move_memory_file,
            list_memory_files,
            list_memory_file_index,
            read_stored_file,
            stored_file_src,
            open_stored_file,
            ask_memory,
            chat_memory,
            prepare_chat_attachments,
            read_clipboard_text,
            write_clipboard,
            open_external_url,
            list_chats,
            create_chat,
            delete_chat,
            get_chat_messages,
            list_provider_catalog,
            list_providers,
            get_active_provider,
            save_provider,
            clear_provider,
            set_active_provider,
            test_provider,
            list_provider_models,
            memory_graph,
            sync_memory
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
