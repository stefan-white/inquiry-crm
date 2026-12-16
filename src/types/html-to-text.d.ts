declare module "html-to-text" {
  interface Options {
    wordwrap: false;
    preserveNewlines?: boolean;
    selectors?: {
      selector: string;
      format?: string;
      options?: { ignoreHref: boolean };
    }[];
  }
  export function compile(options: Options): (html: string) => string;
  export function convert(html: string, options: Options): string;
}
