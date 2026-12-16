// Runtime is the same Node 24 used by the collector. The app otherwise targets Node 20 typings.
declare module "node:sqlite" {
  type Value = string | number | bigint | null;
  export class DatabaseSync {
    constructor(path:string, options?:{readOnly?:boolean});
    exec(sql:string):void;
    close():void;
    prepare(sql:string):{
      run(...args:Value[]):{changes:number|bigint};
      get(...args:Value[]):Record<string,Value>|undefined;
      all(...args:Value[]):Record<string,Value>[];
    };
  }
}
