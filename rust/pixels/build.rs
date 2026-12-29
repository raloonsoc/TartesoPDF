fn main() {
    println!("cargo::rustc-link-arg=--import-memory");
    println!("cargo::rerun-if-changed=build.rs");
}
