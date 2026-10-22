// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
    namespace App {
        // interface Error {}
        // interface Locals {}
        // interface PageData {}
        // interface PageState {}
        // interface Platform {}
    }
    interface ImportMetaEnv {
        /* ビルド時のネットワーク。mock（既定）か test */
        readonly PUBLIC_PRINTHASH_NETWORK?: string
    }
}

export {}
