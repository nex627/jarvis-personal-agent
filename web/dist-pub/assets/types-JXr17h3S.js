function n(s,t){if(typeof s=="object"&&s!==null&&"message"in s){const e=s.message;if(typeof e=="string"&&e.trim())return e}return s instanceof Error&&s.message?s.message:t}export{n as g};
