declare module '*.css?raw' {
  const content: string;
  export default content;
}

declare module '*.wasm?url' {
  const url: string;
  export default url;
}

declare module '*.scss?inline' {
  const content: string;
  export default content;
}

