fn main() {
    println!("cargo:rerun-if-changed=../../shared-ui/characters.json");
    tauri_build::build()
}
