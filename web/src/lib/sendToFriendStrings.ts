import { defineStrings } from "./i18n";

/** Rejected friend lists: `path` names the value in the server's answer. */
export const sendToFriendStrings = defineStrings({
  de: {
    mustBeObject: (path: string) => `${path} muss ein Objekt sein`,
    mustBeText: (path: string) => `${path} muss ein Text sein`,
    mustBeBoolean: (path: string) => `${path} muss ein Wahrheitswert sein`,
    mustBeAccountId: (path: string) => `${path} muss eine positive Konto-ID sein`,
    mustBeList: (path: string) => `${path} muss eine Liste sein`,
  },
  en: {
    mustBeObject: (path) => `${path} must be an object`,
    mustBeText: (path) => `${path} must be text`,
    mustBeBoolean: (path) => `${path} must be true or false`,
    mustBeAccountId: (path) => `${path} must be a positive account ID`,
    mustBeList: (path) => `${path} must be a list`,
  },
});
