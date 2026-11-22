// node_modules/hono/dist/request/constants.js
var GET_MATCH_RESULT = Symbol();

// node_modules/hono/dist/utils/buffer.js
var bufferToFormData = (arrayBuffer, contentType) => {
  return new Response(arrayBuffer, { headers: { "Content-Type": contentType.replace(/^[^;]+/, (mediaType) => mediaType.toLowerCase()) } }).formData();
};

// node_modules/hono/dist/utils/body.js
var MAX_NESTED_OBJECTS = 1e4;
var isRawRequest = (request) => "headers" in request;
var parseBody = async (request, options = /* @__PURE__ */ Object.create(null)) => {
  const { all = false, dot = false } = options;
  const mediaType = (isRawRequest(request) ? request.headers : request.raw.headers).get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (mediaType === "multipart/form-data" || mediaType === "application/x-www-form-urlencoded") return parseFormData(request, {
    all,
    dot
  });
  return {};
};
async function parseFormData(request, options) {
  if (!isRawRequest(request) && request.bodyCache.formData) return convertFormDataToBodyData(await request.bodyCache.formData, options);
  const headers = isRawRequest(request) ? request.headers : request.raw.headers;
  const arrayBuffer = await request.arrayBuffer();
  const formDataPromise = bufferToFormData(arrayBuffer, headers.get("Content-Type") || "");
  if (!isRawRequest(request)) request.bodyCache.formData = formDataPromise;
  const formData = await formDataPromise;
  if (formData) return convertFormDataToBodyData(formData, options);
  return {};
}
function convertFormDataToBodyData(formData, options) {
  const form = /* @__PURE__ */ Object.create(null);
  const nestingState = { count: 0 };
  formData.forEach((value, key) => {
    if (!(options.all || key.endsWith("[]"))) form[key] = value;
    else handleParsingAllValues(form, key, value);
  });
  if (options.dot) Object.entries(form).forEach(([key, value]) => {
    if (key.includes(".")) {
      handleParsingNestedValues(form, key, value, nestingState);
      delete form[key];
    }
  });
  return form;
}
var handleParsingAllValues = (form, key, value) => {
  if (form[key] !== void 0) {
    if (Array.isArray(form[key])) form[key].push(value);
    else form[key] = [form[key], value];
  } else if (!key.endsWith("[]")) form[key] = value;
  else form[key] = [value];
};
var handleParsingNestedValues = (form, key, value, state) => {
  if (/(?:^|\.)__proto__\./.test(key)) return;
  let nestedForm = form;
  const keys = key.split(".", 34);
  if (keys.length > 33) throwNestingLimitExceeded();
  keys.forEach((key2, index) => {
    if (index === keys.length - 1) nestedForm[key2] = value;
    else {
      if (!nestedForm[key2] || typeof nestedForm[key2] !== "object" || Array.isArray(nestedForm[key2]) || nestedForm[key2] instanceof File) {
        if (state.count++ >= MAX_NESTED_OBJECTS) throwNestingLimitExceeded();
        nestedForm[key2] = /* @__PURE__ */ Object.create(null);
      }
      nestedForm = nestedForm[key2];
    }
  });
};
var throwNestingLimitExceeded = () => {
  throw new Error("Nesting limit exceeded");
};

// node_modules/hono/dist/utils/url.js
var splitPath = (path) => {
  const paths = path.split("/");
  if (paths[0] === "") paths.shift();
  return paths;
};
var splitRoutingPath = (routePath) => {
  const { groups, path } = extractGroupsFromPath(routePath);
  const paths = splitPath(path);
  return replaceGroupMarks(paths, groups);
};
var extractGroupsFromPath = (path) => {
  const groups = [];
  path = path.replace(/\{[^}]+\}/g, (match2, index) => {
    const mark = `@${index}`;
    groups.push([mark, match2]);
    return mark;
  });
  return {
    groups,
    path
  };
};
var replaceGroupMarks = (paths, groups) => {
  for (let i = groups.length - 1; i >= 0; i--) {
    const [mark] = groups[i];
    for (let j = paths.length - 1; j >= 0; j--) if (paths[j].includes(mark)) {
      paths[j] = paths[j].replace(mark, groups[i][1]);
      break;
    }
  }
  return paths;
};
var patternCache = {};
var getPattern = (label, next) => {
  if (label === "*") return "*";
  const match2 = label.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
  if (match2) {
    const cacheKey = `${label}#${next}`;
    if (!patternCache[cacheKey]) {
      if (match2[2]) patternCache[cacheKey] = next && next[0] !== ":" && next[0] !== "*" ? [
        cacheKey,
        match2[1],
        new RegExp(`^${match2[2]}(?=/${next})`)
      ] : [
        label,
        match2[1],
        new RegExp(`^${match2[2]}$`)
      ];
      else patternCache[cacheKey] = [
        label,
        match2[1],
        true
      ];
    }
    return patternCache[cacheKey];
  }
  return null;
};
var tryDecode = (str, decoder2) => {
  try {
    return decoder2(str);
  } catch {
    return str.replace(/(?:%[0-9A-Fa-f]{2})+/g, (match2) => {
      try {
        return decoder2(match2);
      } catch {
        return match2;
      }
    });
  }
};
var tryDecodeURI = (str) => tryDecode(str, decodeURI);
var getPath = (request) => {
  const url = request.url;
  const start = url.indexOf("/", url.indexOf(":") + 4);
  let i = start;
  for (; i < url.length; i++) {
    const charCode = url.charCodeAt(i);
    if (charCode === 37) {
      const queryIndex = url.indexOf("?", i);
      const hashIndex = url.indexOf("#", i);
      const end = queryIndex === -1 ? hashIndex === -1 ? void 0 : hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);
      const path = url.slice(start, end);
      return tryDecodeURI(path.includes("%25") ? path.replace(/%25/g, "%2525") : path);
    } else if (charCode === 63 || charCode === 35) break;
  }
  return url.slice(start, i);
};
var getPathNoStrict = (request) => {
  const result = getPath(request);
  return result.length > 1 && result.at(-1) === "/" ? result.slice(0, -1) : result;
};
var stripPathPrefix = (rawPath, decodedPath, prefixLength) => {
  if (rawPath.at(-1) === "/" && decodedPath.at(-1) !== "/") rawPath = rawPath.slice(0, -1);
  let index = 0;
  for (let i = decodedPath.indexOf("/"); i !== -1 && i < prefixLength; i = decodedPath.indexOf("/", i + 1)) {
    index = rawPath.indexOf("/", index + 1);
    if (index === -1) return "/";
  }
  return rawPath.slice(index) || "/";
};
var mergePath = (base, sub, ...rest) => {
  if (rest.length) sub = mergePath(sub, ...rest);
  return `${base?.[0] === "/" ? "" : "/"}${base}${sub === "/" ? "" : `${base?.at(-1) === "/" ? "" : "/"}${sub?.[0] === "/" ? sub.slice(1) : sub}`}`;
};
var checkOptionalParameter = (path) => {
  if (path.charCodeAt(path.length - 1) !== 63 || !path.includes(":")) return null;
  const segments = path.split("/");
  const results = [];
  let basePath = "";
  segments.forEach((segment) => {
    if (segment !== "" && !/\:/.test(segment)) basePath += "/" + segment;
    else if (/\:/.test(segment)) {
      if (segment.charCodeAt(segment.length - 1) === 63) {
        if (results.length === 0 && basePath === "") results.push("/");
        else results.push(basePath);
        const optionalSegment = segment.slice(0, -1);
        basePath += "/" + optionalSegment;
        results.push(basePath);
      } else basePath += "/" + segment;
    }
  });
  return results.filter((v, i, a) => a.indexOf(v) === i);
};
var tryDecodeURIComponent = (str) => str.indexOf("%") !== -1 ? tryDecode(str, decodeURIComponent_) : str;
var _decodeURI = (value) => {
  if (value.indexOf("+") !== -1) value = value.replace(/\+/g, " ");
  return tryDecodeURIComponent(value);
};
var _getQueryParam = (url, key, multiple) => {
  const hashIndex = url.indexOf("#", 8);
  if (hashIndex !== -1) url = url.slice(0, hashIndex);
  let encoded;
  if (!multiple && key && key.indexOf("%") === -1 && key.indexOf("+") === -1) {
    const queryIndex = url.indexOf("?", 8);
    let keyIndex2 = queryIndex;
    if (keyIndex2 === -1) return;
    if (!url.startsWith(key, keyIndex2 + 1)) keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    while (keyIndex2 !== -1) {
      const trailingKeyCode = url.charCodeAt(keyIndex2 + key.length + 1);
      if (trailingKeyCode === 61 || trailingKeyCode === 38 || isNaN(trailingKeyCode)) {
        if (keyIndex2 > queryIndex && /(?:^|&)[^=&]*[%+]/.test(url.slice(queryIndex + 1, keyIndex2))) break;
        if (trailingKeyCode === 61) {
          const valueIndex = keyIndex2 + key.length + 2;
          const endIndex = url.indexOf("&", valueIndex);
          return _decodeURI(url.slice(valueIndex, endIndex === -1 ? void 0 : endIndex));
        }
        return "";
      }
      keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    }
    encoded = /[%+]/.test(url);
    if (!encoded) return;
  }
  const results = /* @__PURE__ */ Object.create(null);
  encoded ??= /[%+]/.test(url);
  let keyIndex = url.indexOf("?", 8);
  while (keyIndex !== -1) {
    const nextKeyIndex = url.indexOf("&", keyIndex + 1);
    let valueIndex = url.indexOf("=", keyIndex);
    if (valueIndex > nextKeyIndex && nextKeyIndex !== -1) valueIndex = -1;
    let name = url.slice(keyIndex + 1, valueIndex === -1 ? nextKeyIndex === -1 ? void 0 : nextKeyIndex : valueIndex);
    if (encoded) name = _decodeURI(name);
    keyIndex = nextKeyIndex;
    if (name === "") continue;
    let value;
    if (valueIndex === -1) value = "";
    else {
      value = url.slice(valueIndex + 1, nextKeyIndex === -1 ? void 0 : nextKeyIndex);
      if (encoded) value = _decodeURI(value);
    }
    if (multiple) {
      if (!(results[name] && Array.isArray(results[name]))) results[name] = [];
      results[name].push(value);
    } else results[name] ??= value;
  }
  return key ? results[key] : results;
};
var getQueryParam = _getQueryParam;
var getQueryParams = (url, key) => {
  return _getQueryParam(url, key, true);
};
var decodeURIComponent_ = decodeURIComponent;

// node_modules/hono/dist/request.js
var HonoRequest = class {
  /**
  * `.raw` can get the raw Request object.
  *
  * @see {@link https://hono.dev/docs/api/request#raw}
  *
  * @example
  * ```ts
  * // For Cloudflare Workers
  * app.post('/', async (c) => {
  *   const metadata = c.req.raw.cf?.hostMetadata?
  *   ...
  * })
  * ```
  */
  raw;
  #validatedData;
  #matchResult;
  routeIndex = 0;
  /**
  * `.path` can get the pathname of the request.
  *
  * @see {@link https://hono.dev/docs/api/request#path}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const pathname = c.req.path // `/about/me`
  * })
  * ```
  */
  path;
  bodyCache = {};
  constructor(request, path = "/", matchResult = [[]]) {
    this.raw = request;
    this.path = path;
    this.#matchResult = matchResult;
  }
  param(key) {
    return key ? this.#getDecodedParam(key) : this.#getAllDecodedParams();
  }
  #getDecodedParam(key) {
    const paramKey = this.#matchResult[0][this.routeIndex]?.[1][key];
    const param = this.#getParamValue(paramKey);
    return param && tryDecodeURIComponent(param);
  }
  #getAllDecodedParams() {
    const decoded = {};
    const keys = Object.keys(this.#matchResult[0][this.routeIndex]?.[1] ?? {});
    for (const key of keys) {
      const value = this.#getParamValue(this.#matchResult[0][this.routeIndex][1][key]);
      if (value !== void 0) decoded[key] = tryDecodeURIComponent(value);
    }
    return decoded;
  }
  #getParamValue(paramKey) {
    return this.#matchResult[1] ? this.#matchResult[1][paramKey] : paramKey;
  }
  query(key) {
    return getQueryParam(this.url, key);
  }
  queries(key) {
    return getQueryParams(this.url, key);
  }
  header(name) {
    if (name) return this.raw.headers.get(name) ?? void 0;
    const headerData = /* @__PURE__ */ Object.create(null);
    this.raw.headers.forEach((value, key) => {
      headerData[key] = value;
    });
    return headerData;
  }
  async parseBody(options) {
    return parseBody(this, options);
  }
  #cachedBody = (key) => {
    const { bodyCache, raw: raw2 } = this;
    const cachedBody = bodyCache[key];
    if (cachedBody) return cachedBody;
    for (const anyCachedKey in bodyCache) return bodyCache[anyCachedKey].then((body) => {
      if (anyCachedKey === "json") body = JSON.stringify(body);
      const contentType = anyCachedKey === "formData" ? void 0 : raw2.headers.get("content-type");
      return new Response(body, { headers: contentType ? { "Content-Type": contentType } : void 0 })[key]();
    });
    return bodyCache[key] = raw2[key]();
  };
  /**
  * `.json()` can parse Request body of type `application/json`
  *
  * @see {@link https://hono.dev/docs/api/request#json}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.json()
  * })
  * ```
  */
  json() {
    return this.#cachedBody("text").then((text) => JSON.parse(text));
  }
  /**
  * `.text()` can parse Request body of type `text/plain`
  *
  * @see {@link https://hono.dev/docs/api/request#text}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.text()
  * })
  * ```
  */
  text() {
    return this.#cachedBody("text");
  }
  /**
  * `.arrayBuffer()` parse Request body as an `ArrayBuffer`
  *
  * @see {@link https://hono.dev/docs/api/request#arraybuffer}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.arrayBuffer()
  * })
  * ```
  */
  arrayBuffer() {
    return this.#cachedBody("arrayBuffer");
  }
  /**
  * `.bytes()` parses the request body as a `Uint8Array`.
  *
  * @see {@link https://hono.dev/docs/api/request#bytes}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.bytes()
  * })
  * ```
  */
  bytes() {
    return this.#cachedBody("arrayBuffer").then((buffer) => new Uint8Array(buffer));
  }
  /**
  * Parses the request body as a `Blob`.
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.blob();
  * });
  * ```
  * @see https://hono.dev/docs/api/request#blob
  */
  blob() {
    return this.#cachedBody("blob");
  }
  /**
  * Parses the request body as `FormData`.
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.formData();
  * });
  * ```
  * @see https://hono.dev/docs/api/request#formdata
  */
  formData() {
    return this.#cachedBody("formData");
  }
  /**
  * Adds validated data to the request.
  *
  * @param target - The target of the validation.
  * @param data - The validated data to add.
  */
  addValidatedData(target, data) {
    (this.#validatedData ??= {})[target] = data;
  }
  valid(target) {
    return this.#validatedData?.[target];
  }
  /**
  * `.url` can get the request url strings.
  *
  * @see {@link https://hono.dev/docs/api/request#url}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const url = c.req.url // `http://localhost:8787/about/me`
  *   ...
  * })
  * ```
  */
  get url() {
    return this.raw.url;
  }
  /**
  * `.method` can get the method name of the request.
  *
  * @see {@link https://hono.dev/docs/api/request#method}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const method = c.req.method // `GET`
  * })
  * ```
  */
  get method() {
    return this.raw.method;
  }
  get [GET_MATCH_RESULT]() {
    return this.#matchResult;
  }
  /**
  * `.matchedRoutes` can return a matched route in the handler
  *
  * @deprecated
  *
  * Use matchedRoutes helper defined in "hono/route" instead.
  *
  * @see {@link https://hono.dev/docs/api/request#matchedroutes}
  *
  * @example
  * ```ts
  * app.use('*', async function logger(c, next) {
  *   await next()
  *   c.req.matchedRoutes.forEach(({ handler, method, path }, i) => {
  *     const name = handler.name || (handler.length < 2 ? '[handler]' : '[middleware]')
  *     console.log(
  *       method,
  *       ' ',
  *       path,
  *       ' '.repeat(Math.max(10 - path.length, 0)),
  *       name,
  *       i === c.req.routeIndex ? '<- respond from here' : ''
  *     )
  *   })
  * })
  * ```
  */
  get matchedRoutes() {
    return this.#matchResult[0].map(([[, route]]) => route);
  }
  /**
  * `.routePath` can retrieve the path registered within the handler
  *
  * @deprecated
  *
  * Use routePath helper defined in "hono/route" instead.
  *
  * @see {@link https://hono.dev/docs/api/request#routepath}
  *
  * @example
  * ```ts
  * app.get('/posts/:id', (c) => {
  *   return c.json({ path: c.req.routePath })
  * })
  * ```
  */
  get routePath() {
    return this.#matchResult[0].map(([[, route]]) => route)[this.routeIndex].path;
  }
};

// node_modules/hono/dist/utils/html.js
var HtmlEscapedCallbackPhase = {
  Stringify: 1,
  BeforeStream: 2,
  Stream: 3
};
var raw = (value, callbacks) => {
  const escapedString = new String(value);
  escapedString.isEscaped = true;
  escapedString.callbacks = callbacks;
  return escapedString;
};
var resolveCallback = async (str, phase, preserveCallbacks, context, buffer) => {
  if (typeof str === "object" && !(str instanceof String)) {
    if (!(str instanceof Promise)) str = str.toString();
    if (str instanceof Promise) str = await str;
  }
  const callbacks = str.callbacks;
  if (!callbacks?.length) return Promise.resolve(str);
  if (buffer) buffer[0] += str;
  else buffer = [str];
  const resStr = Promise.all(callbacks.map((c) => c({
    phase,
    buffer,
    context
  }))).then((res) => Promise.all(res.filter(Boolean).map((str2) => resolveCallback(str2, phase, false, context, buffer))).then(() => buffer[0]));
  if (preserveCallbacks) return raw(await resStr, callbacks);
  else return resStr;
};

// node_modules/hono/dist/context.js
var TEXT_PLAIN = "text/plain; charset=UTF-8";
var setDefaultContentType = (contentType, headers) => {
  return {
    "Content-Type": contentType,
    ...headers
  };
};
var createResponseInstance = (body, init) => new Response(body, init);
var Context = class {
  #rawRequest;
  #req;
  /**
  * `.env` can get bindings (environment variables, secrets, KV namespaces, D1 database, R2 bucket etc.) in Cloudflare Workers.
  *
  * @see {@link https://hono.dev/docs/api/context#env}
  *
  * @example
  * ```ts
  * // Environment object for Cloudflare Workers
  * app.get('*', async c => {
  *   const counter = c.env.COUNTER
  * })
  * ```
  */
  env = {};
  #var;
  finalized = false;
  /**
  * `.error` can get the error object from the middleware if the Handler throws an error.
  *
  * @see {@link https://hono.dev/docs/api/context#error}
  *
  * @example
  * ```ts
  * app.use('*', async (c, next) => {
  *   await next()
  *   if (c.error) {
  *     // do something...
  *   }
  * })
  * ```
  */
  error;
  #status;
  #executionCtx;
  #res;
  #layout;
  #renderer;
  #notFoundHandler;
  #preparedHeaders;
  #matchResult;
  #path;
  /**
  * Creates an instance of the Context class.
  *
  * @param req - The Request object.
  * @param options - Optional configuration options for the context.
  */
  constructor(req, options) {
    this.#rawRequest = req;
    if (options) {
      this.#executionCtx = options.executionCtx;
      this.env = options.env;
      this.#notFoundHandler = options.notFoundHandler;
      this.#path = options.path;
      this.#matchResult = options.matchResult;
    }
  }
  /**
  * `.req` is the instance of {@link HonoRequest}.
  */
  get req() {
    this.#req ??= new HonoRequest(this.#rawRequest, this.#path, this.#matchResult);
    return this.#req;
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#event}
  * The FetchEvent associated with the current request.
  *
  * @throws Will throw an error if the context does not have a FetchEvent.
  */
  get event() {
    if (this.#executionCtx && "respondWith" in this.#executionCtx) return this.#executionCtx;
    else throw Error("This context has no FetchEvent");
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#executionctx}
  * The ExecutionContext associated with the current request.
  *
  * @throws Will throw an error if the context does not have an ExecutionContext.
  */
  get executionCtx() {
    if (this.#executionCtx) return this.#executionCtx;
    else throw Error("This context has no ExecutionContext");
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#res}
  * The Response object for the current request.
  */
  get res() {
    return this.#res ||= createResponseInstance(null, { headers: this.#preparedHeaders ??= new Headers() });
  }
  /**
  * Sets the Response object for the current request.
  *
  * @param _res - The Response object to set.
  */
  set res(_res) {
    if (this.#res && _res) {
      _res = createResponseInstance(_res.body, _res);
      for (const [k, v] of this.#res.headers.entries()) {
        if (k === "content-type") continue;
        if (k === "set-cookie") {
          const cookies = this.#res.headers.getSetCookie();
          _res.headers.delete("set-cookie");
          for (const cookie of cookies) _res.headers.append("set-cookie", cookie);
        } else _res.headers.set(k, v);
      }
    }
    this.#res = _res;
    this.finalized = true;
  }
  /**
  * `.render()` can create a response within a layout.
  *
  * @see {@link https://hono.dev/docs/api/context#render-setrenderer}
  *
  * @example
  * ```ts
  * app.get('/', (c) => {
  *   return c.render('Hello!')
  * })
  * ```
  */
  render = (...args) => {
    this.#renderer ??= (content) => this.html(content);
    return this.#renderer(...args);
  };
  /**
  * Sets the layout for the response.
  *
  * @param layout - The layout to set.
  * @returns The layout function.
  */
  setLayout = (layout) => this.#layout = layout;
  /**
  * Gets the current layout for the response.
  *
  * @returns The current layout function.
  */
  getLayout = () => this.#layout;
  /**
  * `.setRenderer()` can set the layout in the custom middleware.
  *
  * @see {@link https://hono.dev/docs/api/context#render-setrenderer}
  *
  * @example
  * ```tsx
  * app.use('*', async (c, next) => {
  *   c.setRenderer((content) => {
  *     return c.html(
  *       <html>
  *         <body>
  *           <p>{content}</p>
  *         </body>
  *       </html>
  *     )
  *   })
  *   await next()
  * })
  * ```
  */
  setRenderer = (renderer) => {
    this.#renderer = renderer;
  };
  /**
  * `.header()` can set headers.
  *
  * @see {@link https://hono.dev/docs/api/context#header}
  *
  * @example
  * ```ts
  * app.get('/welcome', (c) => {
  *   // Set headers
  *   c.header('X-Message', 'Hello!')
  *   c.header('Content-Type', 'text/plain')
  *
  *   // Append multiple headers using the append option (e.g. Vary)
  *   c.header('Vary', 'Accept-Encoding', { append: true })
  *   c.header('Vary', 'User-Agent', { append: true })
  *
  *   return c.body('Thank you for coming')
  * })
  * ```
  */
  header = (name, value, options) => {
    if (this.finalized && !this.#res.bodyUsed) this.#res = createResponseInstance(this.#res.body, this.#res);
    const headers = this.#res ? this.#res.headers : this.#preparedHeaders ??= new Headers();
    if (value === void 0) headers.delete(name);
    else if (options?.append) headers.append(name, value);
    else headers.set(name, value);
  };
  status = (status) => {
    this.#status = status;
  };
  /**
  * `.set()` can set the value specified by the key.
  *
  * @see {@link https://hono.dev/docs/api/context#set-get}
  *
  * @example
  * ```ts
  * app.use('*', async (c, next) => {
  *   c.set('message', 'Hono is hot!!')
  *   await next()
  * })
  * ```
  */
  set = (key, value) => {
    this.#var ??= /* @__PURE__ */ new Map();
    this.#var.set(key, value);
  };
  /**
  * `.get()` can use the value specified by the key.
  *
  * @see {@link https://hono.dev/docs/api/context#set-get}
  *
  * @example
  * ```ts
  * app.get('/', (c) => {
  *   const message = c.get('message')
  *   return c.text(`The message is "${message}"`)
  * })
  * ```
  */
  get = (key) => {
    return this.#var ? this.#var.get(key) : void 0;
  };
  /**
  * `.var` can access the value of a variable.
  *
  * @see {@link https://hono.dev/docs/api/context#var}
  *
  * @example
  * ```ts
  * const result = c.var.client.oneMethod()
  * ```
  */
  get var() {
    if (!this.#var) return {};
    return Object.fromEntries(this.#var);
  }
  #newResponse(data, arg, headers) {
    let responseHeaders = this.#res ? new Headers(this.#res.headers) : this.#preparedHeaders;
    if (typeof arg === "object" && arg.headers) {
      responseHeaders ??= new Headers();
      for (const [key, value] of new Headers(arg.headers)) if (key === "set-cookie") responseHeaders.append(key, value);
      else responseHeaders.set(key, value);
    }
    if (headers) {
      if (!responseHeaders) {
        let count = 0;
        for (const k in headers) if (++count > 1 || typeof headers[k] !== "string") {
          responseHeaders = new Headers();
          break;
        }
      }
      if (responseHeaders) for (const k in headers) {
        const v = headers[k];
        if (typeof v === "string") responseHeaders.set(k, v);
        else {
          responseHeaders.delete(k);
          for (const v2 of v) responseHeaders.append(k, v2);
        }
      }
    }
    const status = typeof arg === "number" ? arg : arg?.status ?? this.#status;
    return createResponseInstance(data, {
      status,
      headers: responseHeaders ?? headers
    });
  }
  newResponse = (...args) => this.#newResponse(...args);
  /**
  * `.body()` can return the HTTP response.
  * You can set headers with `.header()` and set HTTP status code with `.status`.
  * This can also be set in `.text()`, `.json()` and so on.
  *
  * @see {@link https://hono.dev/docs/api/context#body}
  *
  * @example
  * ```ts
  * app.get('/welcome', (c) => {
  *   // Set headers
  *   c.header('X-Message', 'Hello!')
  *   c.header('Content-Type', 'text/plain')
  *   // Set HTTP status code
  *   c.status(201)
  *
  *   // Return the response body
  *   return c.body('Thank you for coming')
  * })
  * ```
  */
  body = (data, arg, headers) => this.#newResponse(data, arg, headers);
  /**
  * `.text()` can render text as `Content-Type:text/plain`.
  *
  * @see {@link https://hono.dev/docs/api/context#text}
  *
  * @example
  * ```ts
  * app.get('/say', (c) => {
  *   return c.text('Hello!')
  * })
  * ```
  */
  text = (text, arg, headers) => {
    return !this.#preparedHeaders && !this.#status && !arg && !headers && !this.finalized ? new Response(text) : this.#newResponse(text, arg, setDefaultContentType(TEXT_PLAIN, headers));
  };
  /**
  * `.json()` can render JSON as `Content-Type:application/json`.
  *
  * @see {@link https://hono.dev/docs/api/context#json}
  *
  * @example
  * ```ts
  * app.get('/api', (c) => {
  *   return c.json({ message: 'Hello!' })
  * })
  * ```
  */
  json = (object, arg, headers) => {
    return this.#newResponse(JSON.stringify(object), arg, setDefaultContentType("application/json", headers));
  };
  html = (html, arg, headers) => {
    const res = (html2) => this.#newResponse(html2, arg, setDefaultContentType("text/html; charset=UTF-8", headers));
    return typeof html === "object" ? resolveCallback(html, HtmlEscapedCallbackPhase.Stringify, false, {}).then(res) : res(html);
  };
  /**
  * `.redirect()` can Redirect, default status code is 302.
  *
  * @see {@link https://hono.dev/docs/api/context#redirect}
  *
  * @example
  * ```ts
  * app.get('/redirect', (c) => {
  *   return c.redirect('/')
  * })
  * app.get('/redirect-permanently', (c) => {
  *   return c.redirect('/', 301)
  * })
  * ```
  */
  redirect = (location, status) => {
    const locationString = String(location);
    this.header("Location", !/[^\x00-\xFF]/.test(locationString) ? locationString : encodeURI(locationString));
    return this.newResponse(null, status ?? 302);
  };
  /**
  * `.notFound()` can return the Not Found Response.
  *
  * @see {@link https://hono.dev/docs/api/context#notfound}
  *
  * @example
  * ```ts
  * app.get('/notfound', (c) => {
  *   return c.notFound()
  * })
  * ```
  */
  notFound = () => {
    this.#notFoundHandler ??= () => createResponseInstance();
    return this.#notFoundHandler(this);
  };
};

// node_modules/hono/dist/compose.js
var compose = (middleware, onError, onNotFound) => {
  return (context, next) => {
    let index = -1;
    return dispatch(0);
    async function dispatch(i) {
      if (i <= index) throw new Error("next() called multiple times");
      index = i;
      let res;
      let isError = false;
      let handler;
      if (middleware[i]) {
        handler = middleware[i][0][0];
        context.req.routeIndex = i;
      } else handler = i === middleware.length && next || void 0;
      if (handler) try {
        res = await handler(context, () => dispatch(i + 1));
      } catch (err) {
        if (err instanceof Error && onError) {
          context.error = err;
          res = await onError(err, context);
          isError = true;
        } else throw err;
      }
      else if (context.finalized === false && onNotFound) res = await onNotFound(context);
      if (res && (context.finalized === false || isError)) context.res = res;
      return context;
    }
  };
};

// node_modules/hono/dist/router.js
var METHODS = [
  "get",
  "post",
  "put",
  "delete",
  "options",
  "patch",
  "query"
];
var MESSAGE_MATCHER_IS_ALREADY_BUILT = "Can not add a route since the matcher is already built.";
var UnsupportedPathError = class extends Error {
};

// node_modules/hono/dist/utils/constants.js
var COMPOSED_HANDLER = "__COMPOSED_HANDLER";

// node_modules/hono/dist/utils/mount.js
var getPathPrefixLength = (c, pathPrefix, routePath) => {
  if (!/[:*]/.test(pathPrefix)) return pathPrefix.length;
  const path = c.req.path;
  const matchResult = c.req[GET_MATCH_RESULT];
  const paramNames = /* @__PURE__ */ new Set();
  let length = 0;
  for (const part of splitRoutingPath(pathPrefix)) {
    const pattern = getPattern(part);
    if (pattern && pattern !== "*") {
      const name = pattern[1];
      if (paramNames.has(name)) throw new Error(`mount(): Duplicate path parameter "${name}" in "${routePath}".`);
      paramNames.add(name);
    }
    if (pattern && pattern !== "*" && pattern[2] !== true) {
      const value = matchResult.length === 2 ? matchResult[1][matchResult[0][c.req.routeIndex][1][pattern[1]]] : matchResult[0][c.req.routeIndex][1][pattern[1]];
      length += value.length + 1;
    } else if (pattern || part.endsWith("*")) {
      const end = path.indexOf("/", length + 1);
      length = end === -1 ? path.length : end;
    } else length += part.length + 1;
  }
  return length;
};
var createMountedRequest = (c, pathPrefix, routePath) => {
  if (/[^/]\*$/.test(routePath)) throw new Error(`mount(): Wildcard must follow "/" in "${routePath}".`);
  const url = new URL(c.req.raw.url);
  url.pathname = stripPathPrefix(url.pathname, c.req.path, getPathPrefixLength(c, pathPrefix, routePath));
  return new Request(url, c.req.raw);
};

// node_modules/hono/dist/hono-base.js
var notFoundHandler = (c) => {
  return c.text("404 Not Found", 404);
};
var errorHandler = (err, c) => {
  if ("getResponse" in err) {
    const res = err.getResponse();
    return c.newResponse(res.body, res);
  }
  console.error(err);
  return c.text("Internal Server Error", 500);
};
var Hono = class Hono2 {
  get;
  post;
  put;
  delete;
  options;
  patch;
  query;
  all;
  on;
  use;
  router;
  getPath;
  _basePath = "/";
  #path = "/";
  routes = [];
  constructor(options = {}) {
    [...METHODS, "all"].forEach((method) => {
      this[method] = (args1, ...args) => {
        const methodName = method.toUpperCase();
        if (typeof args1 === "string") this.#path = args1;
        else this.#addRoute(methodName, this.#path, args1);
        args.forEach((handler) => {
          this.#addRoute(methodName, this.#path, handler);
        });
        return this;
      };
    });
    this.on = (method, path, ...handlers) => {
      for (const p of [path].flat()) {
        this.#path = p;
        for (const m of [method].flat()) {
          const methodName = m.toUpperCase();
          for (const handler of handlers) this.#addRoute(methodName, this.#path, handler);
        }
      }
      return this;
    };
    this.use = (arg1, ...handlers) => {
      if (typeof arg1 === "string") this.#path = arg1;
      else {
        this.#path = "*";
        handlers.unshift(arg1);
      }
      handlers.forEach((handler) => {
        this.#addRoute("ALL", this.#path, handler);
      });
      return this;
    };
    const { strict, ...optionsWithoutStrict } = options;
    Object.assign(this, optionsWithoutStrict);
    this.getPath = strict ?? true ? options.getPath ?? getPath : getPathNoStrict;
  }
  #clone() {
    const clone = new Hono2({
      router: this.router,
      getPath: this.getPath
    });
    clone.errorHandler = this.errorHandler;
    clone.#notFoundHandler = this.#notFoundHandler;
    clone.routes = this.routes;
    return clone;
  }
  #notFoundHandler = notFoundHandler;
  errorHandler = errorHandler;
  /**
  * `.route()` allows grouping other Hono instance in routes.
  *
  * @see {@link https://hono.dev/docs/api/routing#grouping}
  *
  * @param {string} path - base Path
  * @param {Hono} app - other Hono instance
  * @returns {Hono} routed Hono instance
  *
  * @example
  * ```ts
  * const app = new Hono()
  * const app2 = new Hono()
  *
  * app2.get("/user", (c) => c.text("user"))
  * app.route("/api", app2) // GET /api/user
  * ```
  */
  route(path, app2) {
    const subApp = this.basePath(path);
    app2.routes.map((r) => {
      let handler;
      if (app2.errorHandler === errorHandler) handler = r.handler;
      else {
        handler = async (c, next) => (await compose([], app2.errorHandler)(c, () => r.handler(c, next))).res;
        handler[COMPOSED_HANDLER] = r.handler;
      }
      subApp.#addRoute(r.method, r.path, handler, r.basePath);
    });
    return this;
  }
  /**
  * `.basePath()` allows base paths to be specified.
  *
  * @see {@link https://hono.dev/docs/api/routing#base-path}
  *
  * @param {string} path - base Path
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * const api = new Hono().basePath('/api')
  * ```
  */
  basePath(path) {
    const subApp = this.#clone();
    subApp._basePath = mergePath(this._basePath, path);
    return subApp;
  }
  /**
  * `.onError()` handles an error and returns a customized Response.
  *
  * @see {@link https://hono.dev/docs/api/hono#error-handling}
  *
  * @param {ErrorHandler} handler - request Handler for error
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * app.onError((err, c) => {
  *   console.error(`${err}`)
  *   return c.text('Custom Error Message', 500)
  * })
  * ```
  */
  onError = (handler) => {
    this.errorHandler = handler;
    return this;
  };
  /**
  * `.notFound()` allows you to customize a Not Found Response.
  *
  * @see {@link https://hono.dev/docs/api/hono#not-found}
  *
  * @param {NotFoundHandler} handler - request handler for not-found
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * app.notFound((c) => {
  *   return c.text('Custom 404 Message', 404)
  * })
  * ```
  */
  notFound = (handler) => {
    this.#notFoundHandler = handler;
    return this;
  };
  /**
  * `.mount()` allows you to mount applications built with other frameworks into your Hono application.
  *
  * @deprecated Use `mount()` from `hono/mount` instead. `.mount()` will be removed in v5.
  *
  * @see {@link https://hono.dev/docs/api/hono#mount}
  *
  * @param {string} path - base Path
  * @param {Function} applicationHandler - other Request Handler
  * @param {MountOptions} [options] - options of `.mount()`
  * @returns {Hono} mounted Hono instance
  *
  * @example
  * ```ts
  * import { Router as IttyRouter } from 'itty-router'
  * import { Hono } from 'hono'
  * // Create itty-router application
  * const ittyRouter = IttyRouter()
  * // GET /itty-router/hello
  * ittyRouter.get('/hello', () => new Response('Hello from itty-router'))
  *
  * const app = new Hono()
  * app.mount('/itty-router', ittyRouter.handle)
  * ```
  *
  * @example
  * ```ts
  * const app = new Hono()
  * // Send the request to another application without modification.
  * app.mount('/app', anotherApp, {
  *   replaceRequest: (req) => req,
  * })
  * ```
  */
  mount(path, applicationHandler, options) {
    let replaceRequest;
    let optionHandler;
    if (options) {
      if (typeof options === "function") optionHandler = options;
      else {
        optionHandler = options.optionHandler;
        if (options.replaceRequest === false) replaceRequest = (request) => request;
        else replaceRequest = options.replaceRequest;
      }
    }
    const getOptions = optionHandler ? (c) => {
      const options2 = optionHandler(c);
      return Array.isArray(options2) ? options2 : [options2];
    } : (c) => {
      let executionContext = void 0;
      try {
        executionContext = c.executionCtx;
      } catch {
      }
      return [c.env, executionContext];
    };
    const mergedPath = mergePath(this._basePath, path);
    const defaultReplaceRequest = (c) => createMountedRequest(c, mergedPath.replace(/\/$/, ""), mergePath(mergedPath, "*"));
    const handler = async (c, next) => {
      const res = await applicationHandler(replaceRequest ? replaceRequest(c.req.raw) : defaultReplaceRequest(c), ...getOptions(c));
      if (res) return res;
      await next();
    };
    this.#addRoute("ALL", mergePath(path, "*"), handler);
    return this;
  }
  #addRoute(method, path, handler, baseRoutePath) {
    path = mergePath(this._basePath, path);
    const r = {
      basePath: baseRoutePath !== void 0 ? mergePath(this._basePath, baseRoutePath) : this._basePath,
      path,
      method,
      handler
    };
    this.router.add(method, path, [handler, r]);
    this.routes.push(r);
  }
  #handleError(err, c) {
    if (err instanceof Error) return this.errorHandler(err, c);
    throw err;
  }
  #dispatch(request, executionCtx, env, method) {
    if (method === "HEAD") return (async () => new Response(null, await this.#dispatch(request, executionCtx, env, "GET")))();
    const path = this.getPath(request, { env });
    const matchResult = this.router.match(method, path);
    const c = new Context(request, {
      path,
      matchResult,
      env,
      executionCtx,
      notFoundHandler: this.#notFoundHandler
    });
    if (matchResult[0].length === 1) {
      let res;
      try {
        res = matchResult[0][0][0][0](c, async () => {
          c.res = await this.#notFoundHandler(c);
        });
      } catch (err) {
        return this.#handleError(err, c);
      }
      return res instanceof Promise ? res.then((resolved) => resolved || (c.finalized ? c.res : this.#notFoundHandler(c))).catch((err) => this.#handleError(err, c)) : res ?? this.#notFoundHandler(c);
    }
    const composed = compose(matchResult[0], this.errorHandler, this.#notFoundHandler);
    return (async () => {
      try {
        const context = await composed(c);
        if (!context.finalized) throw new Error("Context is not finalized. Did you forget to return a Response object or `await next()`?");
        return context.res;
      } catch (err) {
        return this.#handleError(err, c);
      }
    })();
  }
  /**
  * `.fetch()` will be entry point of your app.
  *
  * @see {@link https://hono.dev/docs/api/hono#fetch}
  *
  * @param {Request} request - request Object of request
  * @param {Env} env - env Object
  * @param {ExecutionContext} executionCtx - context of execution
  * @returns {Response | Promise<Response>} response of request
  *
  */
  fetch = (request, ...rest) => {
    return this.#dispatch(request, rest[1], rest[0], request.method);
  };
  /**
  * `.request()` is a useful method for testing.
  * You can pass a URL or pathname to send a GET request.
  * app will return a Response object.
  * ```ts
  * test('GET /hello is ok', async () => {
  *   const res = await app.request('/hello')
  *   expect(res.status).toBe(200)
  * })
  * ```
  * @see https://hono.dev/docs/api/hono#request
  */
  request = (input, requestInit, Env, executionCtx) => {
    if (input instanceof Request) return this.fetch(requestInit ? new Request(input, requestInit) : input, Env, executionCtx);
    input = input.toString();
    return this.fetch(new Request(/^https?:\/\//.test(input) ? input : `http://localhost${mergePath("/", input)}`, requestInit), Env, executionCtx);
  };
  /**
  * `.fire()` automatically adds a global fetch event listener.
  * This can be useful for environments that adhere to the Service Worker API, such as non-ES module Cloudflare Workers.
  * @deprecated
  * Use `fire` from `hono/service-worker` instead.
  * ```ts
  * import { Hono } from 'hono'
  * import { fire } from 'hono/service-worker'
  *
  * const app = new Hono()
  * // ...
  * fire(app)
  * ```
  * @see https://hono.dev/docs/api/hono#fire
  * @see https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
  * @see https://developers.cloudflare.com/workers/reference/migrate-to-module-workers/
  */
  fire = () => {
    addEventListener("fetch", (event) => {
      event.respondWith(this.#dispatch(event.request, event, void 0, event.request.method));
    });
  };
};

// node_modules/hono/dist/router/utils.js
var createNullObject = () => /* @__PURE__ */ Object.create(null);

// node_modules/hono/dist/router/reg-exp-router/matcher.js
var emptyParam = [];
function match(method, path) {
  const matchers = this.buildAllMatchers();
  const match2 = ((method2, path2) => {
    const matcher = matchers[method2] || matchers["ALL"];
    const staticMatch = matcher[2][path2];
    if (staticMatch) return staticMatch;
    const match3 = path2.match(matcher[0]);
    if (!match3) return [[], emptyParam];
    const index = match3.indexOf("", 1);
    return [matcher[1][index], match3];
  });
  this.match = match2;
  return match2(method, path);
}

// node_modules/hono/dist/router/reg-exp-router/node.js
var LABEL_REG_EXP_STR = "[^/]+";
var ONLY_WILDCARD_REG_EXP_STR = "[^]*";
var TAIL_WILDCARD_REG_EXP_STR = "(?:|/[^]*)";
var PATH_ERROR = Symbol();
var regExpMetaChars = /* @__PURE__ */ new Set(".\\+*[^]$()");
function compareKey(a, b) {
  if (a.length === 1) return b.length === 1 ? a < b ? -1 : 1 : -1;
  if (b.length === 1) return 1;
  if (a === "[^]*" || a === "(?:|/[^]*)") return b === "[^]*" ? -1 : 1;
  else if (b === "[^]*" || b === "(?:|/[^]*)") return -1;
  if (a === "[^/]+") return 1;
  else if (b === "[^/]+") return -1;
  return a.length === b.length ? a < b ? -1 : 1 : b.length - a.length;
}
var Node = class Node2 {
  #index;
  #varIndex;
  #children = createNullObject();
  insert(tokens, index, paramMap, context, keys) {
    let node = this;
    for (let i = 0, len = tokens.length; i < len; i++) {
      const token = tokens[i];
      const pattern = token.length === 1 ? token === "*" ? i === len - 1 ? [
        "",
        "",
        ONLY_WILDCARD_REG_EXP_STR
      ] : [
        "",
        "",
        LABEL_REG_EXP_STR
      ] : null : token === "/*" ? [
        "",
        "",
        TAIL_WILDCARD_REG_EXP_STR
      ] : token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
      let nextNode;
      if (pattern) {
        const name = pattern[1];
        let regexpStr = pattern[2] || "[^/]+";
        if (name && pattern[2]) {
          if (new RegExp(regexpStr).test("")) throw PATH_ERROR;
          regexpStr = regexpStr.replace(/^\((?!\?:)(?=[^)]+\)$)/, "(?:");
          if (/\((?!\?:)/.test(regexpStr)) throw PATH_ERROR;
          if (regexpStr.length === 1 && regExpMetaChars.has(regexpStr)) throw PATH_ERROR;
        }
        keys.push(regexpStr);
        nextNode = node.#children[regexpStr];
        if (!nextNode) {
          if (regexpStr !== "[^]*" && regexpStr !== "(?:|/[^]*)") {
            for (const k in node.#children) if ((regexpStr.length > 1 || k.length > 1) && k !== "[^]*" && k !== "(?:|/[^]*)") throw PATH_ERROR;
          }
          nextNode = node.#children[regexpStr] = new Node2();
        }
        if (name !== "") {
          nextNode.#varIndex ??= context.varIndex++;
          paramMap.push([name, nextNode.#varIndex]);
        }
      } else {
        keys.push(token);
        nextNode = node.#children[token];
        if (!nextNode) {
          for (const k in node.#children) if (k.length > 1 && k !== "[^]*" && k !== "(?:|/[^]*)") throw PATH_ERROR;
          nextNode = node.#children[token] = new Node2();
        }
      }
      node = nextNode;
    }
    if (node.#index !== void 0) throw PATH_ERROR;
    node.#index = index;
  }
  buildRegExpStr() {
    const strList = Object.keys(this.#children).sort(compareKey).map((k) => {
      const c = this.#children[k];
      const childStr = c.buildRegExpStr();
      return childStr === "" ? "" : (typeof c.#varIndex === "number" ? `(${k})@${c.#varIndex}` : regExpMetaChars.has(k) ? `\\${k}` : k) + childStr;
    }).filter(Boolean);
    if (typeof this.#index === "number" && this.#index !== -1) strList.unshift(`#${this.#index}`);
    if (strList.length === 0) return "";
    if (strList.length === 1) return strList[0];
    return "(?:" + strList.join("|") + ")";
  }
};

// node_modules/hono/dist/router/reg-exp-router/trie.js
var Trie = class {
  #context = { varIndex: 0 };
  #root = new Node();
  #index = 0;
  paths = createNullObject();
  insert(path, isStatic) {
    const keys = [];
    if (isStatic) {
      this.#root.insert(path.split(""), -1, [], this.#context, keys);
      this.paths[path] = [
        -1,
        [],
        keys
      ];
      return;
    }
    const paramAssoc = [];
    const groups = [];
    let markedPath = path;
    for (let i = 0; ; ) {
      let replaced = false;
      markedPath = markedPath.replace(/\{(?:\{[\d,]+\}|[^}])+\}/g, (m) => {
        const mark = `@\\${i}`;
        groups[i] = [mark, m];
        i++;
        replaced = true;
        return mark;
      });
      if (!replaced) break;
    }
    const tokens = markedPath.match(/(?::[^\/]+)|(?:\/\*$)|./gs) || [];
    for (let i = groups.length - 1; i >= 0; i--) {
      const [mark] = groups[i];
      for (let j = tokens.length - 1; j >= 0; j--) if (tokens[j].indexOf(mark) !== -1) {
        tokens[j] = tokens[j].replace(mark, groups[i][1]);
        break;
      }
    }
    this.#root.insert(tokens, this.#index, paramAssoc, this.#context, keys);
    this.paths[path] = [
      this.#index++,
      paramAssoc,
      keys
    ];
  }
  buildRegExp() {
    let regexp = this.#root.buildRegExpStr();
    if (regexp === "") return [
      /^$/,
      [],
      []
    ];
    let captureIndex = 0;
    const indexReplacementMap = [];
    const paramReplacementMap = [];
    regexp = regexp.replace(/#(\d+)|@(\d+)|\.\*\$/g, (_, handlerIndex, paramIndex) => {
      if (handlerIndex !== void 0) {
        indexReplacementMap[++captureIndex] = Number(handlerIndex);
        return "$()";
      }
      if (paramIndex !== void 0) {
        paramReplacementMap[Number(paramIndex)] = ++captureIndex;
        return "";
      }
      return "";
    });
    return [
      new RegExp(`^${regexp}`),
      indexReplacementMap,
      paramReplacementMap
    ];
  }
};

// node_modules/hono/dist/router/reg-exp-router/router.js
function endsWithWildcard(keys) {
  const tail = keys[keys.length - 1];
  return tail === "[^]*" || tail === "(?:|/[^]*)";
}
function covers(wildcard, target) {
  const last = wildcard.length - 1;
  for (let i = 0; i < last; i++) if (wildcard[i] !== target[i]) return false;
  return wildcard[last] === "[^]*" || target.length === last || target[last] === "/";
}
var RegExpRouter = class {
  name = "RegExpRouter";
  #handlers;
  #tries;
  constructor() {
    this.#handlers = { ["ALL"]: [] };
    this.#tries = { ["ALL"]: new Trie() };
  }
  #insertPath(method, path) {
    try {
      this.#tries[method].insert(path, !/\*|\/:/.test(path));
    } catch (e) {
      throw e === PATH_ERROR ? new UnsupportedPathError(path) : e;
    }
  }
  add(method, path, handler) {
    const handlers = this.#handlers;
    if (!handlers) throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    const tries = this.#tries;
    if (!handlers[method]) {
      tries[method] = new Trie();
      handlers[method] = [...handlers["ALL"]];
      for (const p in tries["ALL"].paths) this.#insertPath(method, p);
    }
    if (path === "/*") path = "*";
    const methods = method === "ALL" ? Object.keys(handlers) : [method];
    const paths = checkOptionalParameter(path) || [path];
    for (const path2 of paths) for (const m of methods) {
      if (!tries[m].paths[path2]) this.#insertPath(m, path2);
      handlers[m].push([handler, path2]);
    }
  }
  match = match;
  buildAllMatchers() {
    const matchers = createNullObject();
    for (const method of Object.keys(this.#handlers)) matchers[method] = this.#buildMatcher(method);
    this.#handlers = this.#tries = void 0;
    return matchers;
  }
  #buildMatcher(method) {
    const handlers = this.#handlers[method];
    const trie = this.#tries[method];
    const staticMap = createNullObject();
    const handlerData = [];
    const [regexp, indexReplacementMap, paramReplacementMap] = trie.buildRegExp();
    const own = createNullObject();
    const entries = handlers.map(([h, p], i) => {
      (own[p] ??= []).push(i);
      return [h, trie.paths[p][1].reduceRight((map, [key, varIndex]) => {
        map[key] = paramReplacementMap[varIndex];
        return map;
      }, createNullObject())];
    });
    const wildcards = Object.keys(own).filter((p) => endsWithWildcard(trie.paths[p][2]));
    for (const path in trie.paths) {
      const [index, , keys] = trie.paths[path];
      const indexes = [...own[path]];
      for (const p of wildcards) if (p !== path && covers(trie.paths[p][2], keys)) indexes.push(...own[p]);
      const data = indexes.sort((a, b) => a - b).map((i) => entries[i]);
      if (index === -1) {
        const last = Math.max(-1, ...data.flatMap(([, map]) => Object.values(map)));
        staticMap[path] = [data, last === -1 ? emptyParam : path.match(regexp).slice(0, last + 1)];
      } else handlerData[index] = data;
    }
    return [
      regexp,
      indexReplacementMap.map((i) => handlerData[i]),
      staticMap
    ];
  }
};

// node_modules/hono/dist/router/smart-router/router.js
var SmartRouter = class {
  name = "SmartRouter";
  #routers = [];
  #routes = [];
  constructor(init) {
    this.#routers = init.routers;
  }
  add(method, path, handler) {
    if (!this.#routes) throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    this.#routes.push([
      method,
      path,
      handler
    ]);
  }
  match(method, path) {
    if (!this.#routes) throw new Error("Fatal error");
    const routers = this.#routers;
    const routes = this.#routes;
    const len = routers.length;
    let i = 0;
    let res;
    for (; i < len; i++) {
      const router = routers[i];
      try {
        for (let i2 = 0, len2 = routes.length; i2 < len2; i2++) router.add(...routes[i2]);
        res = router.match(method, path);
      } catch (e) {
        if (e instanceof UnsupportedPathError) continue;
        throw e;
      }
      this.match = router.match.bind(router);
      this.#routers = [router];
      this.#routes = void 0;
      break;
    }
    if (i === len) throw new Error("Fatal error");
    this.name = `SmartRouter + ${this.activeRouter.name}`;
    return res;
  }
  get activeRouter() {
    if (this.#routes || this.#routers.length !== 1) throw new Error("No active router has been determined yet.");
    return this.#routers[0];
  }
};

// node_modules/hono/dist/router/trie-router/node.js
var emptyParams = createNullObject();
var order = 0;
var Node3 = class Node4 {
  #methods = [];
  #children = createNullObject();
  #patterns = [];
  #pattern;
  #params = emptyParams;
  insert(method, path, handler) {
    let curNode = this;
    const parts = splitRoutingPath(path);
    const possibleKeys = /* @__PURE__ */ new Set();
    let i = 0;
    for (const p of parts) {
      const nextP = parts[++i];
      const pattern = getPattern(p, nextP) || (nextP === void 0 && p && p.indexOf("*") === p.length - 1 ? p : null);
      const isParam = Array.isArray(pattern);
      const key = isParam ? pattern[0] : pattern || p;
      const child = curNode.#children[key] ||= new Node4();
      if (pattern && !child.#pattern) {
        child.#pattern = pattern;
        curNode.#patterns.push(child);
      }
      curNode = child;
      if (isParam) possibleKeys.add(pattern[1]);
    }
    curNode.#methods.push({ [method]: {
      handler,
      possibleKeys: [...possibleKeys],
      score: ++order
    } });
  }
  #pushHandlerSets(handlerSets, node, method, nodeParams, params) {
    for (let i = 0, len = node.#methods.length; i < len; i++) {
      const m = node.#methods[i];
      const handlerSet = m[method] || m["ALL"];
      if (handlerSet) {
        handlerSet.params = createNullObject();
        handlerSets.push(handlerSet);
        for (let i2 = 0, len2 = handlerSet.possibleKeys.length; i2 < len2; i2++) {
          const key = handlerSet.possibleKeys[i2];
          handlerSet.params[key] = params?.[key] && !i2 ? params[key] : nodeParams[key] ?? params?.[key];
        }
      }
    }
  }
  search(method, path) {
    const handlerSets = [];
    this.#params = emptyParams;
    let curNodes = [this];
    const parts = splitPath(path);
    const curNodesQueue = [];
    const len = parts.length;
    let partOffsets = null;
    for (let i = 0; i < len; i++) {
      const part = parts[i];
      const isLast = i === len - 1;
      const tempNodes = [];
      for (let j = 0, len2 = curNodes.length; j < len2; j++) {
        const node = curNodes[j];
        const nextNode = node.#children[part];
        if (nextNode) {
          nextNode.#params = node.#params;
          if (isLast) {
            if (nextNode.#children["*"]) this.#pushHandlerSets(handlerSets, nextNode.#children["*"], method, node.#params);
            this.#pushHandlerSets(handlerSets, nextNode, method, node.#params);
          } else tempNodes.push(nextNode);
        }
        for (const child of node.#patterns) {
          const pattern = child.#pattern;
          const params = node.#params === emptyParams ? {} : { ...node.#params };
          if (typeof pattern === "string") {
            if (pattern === "*" || part.startsWith(pattern.slice(0, -1))) {
              this.#pushHandlerSets(handlerSets, child, method, node.#params);
              if (pattern === "*") {
                child.#params = params;
                tempNodes.push(child);
              }
            }
            continue;
          }
          const [, name, matcher] = pattern;
          if (!part && matcher === true) continue;
          if (matcher !== true) {
            if (!partOffsets) {
              partOffsets = [];
              let offset = path[0] === "/" ? 1 : 0;
              for (let p = 0; p < len; p++) {
                partOffsets[p] = offset;
                offset += parts[p].length + 1;
              }
            }
            const restPathString = path.slice(partOffsets[i]);
            const m = matcher.exec(restPathString);
            if (m) {
              if (!Object.hasOwn(params, name)) params[name] = m[0];
              this.#pushHandlerSets(handlerSets, child, method, node.#params, params);
              if (m[0].length === restPathString.length && child.#children["*"]) this.#pushHandlerSets(handlerSets, child.#children["*"], method, node.#params, params);
              for (const _ in child.#children) {
                child.#params = params;
                const componentCount = m[0].match(/\//g)?.length ?? 0;
                (curNodesQueue[componentCount] ||= []).push(child);
                break;
              }
              continue;
            }
          }
          if (matcher === true || matcher.test(part)) {
            if (!Object.hasOwn(params, name)) params[name] = part;
            if (isLast) {
              this.#pushHandlerSets(handlerSets, child, method, params, node.#params);
              if (child.#children["*"]) this.#pushHandlerSets(handlerSets, child.#children["*"], method, params, node.#params);
            } else {
              child.#params = params;
              tempNodes.push(child);
            }
          }
        }
      }
      const shifted = curNodesQueue.shift();
      curNodes = shifted ? tempNodes.concat(shifted) : tempNodes;
    }
    if (handlerSets[1]) handlerSets.sort((a, b) => {
      return a.score - b.score;
    });
    return [handlerSets.map(({ handler, params }) => [handler, params])];
  }
};

// node_modules/hono/dist/router/trie-router/router.js
var TrieRouter = class {
  name = "TrieRouter";
  #node = new Node3();
  add(method, path, handler) {
    for (const result of checkOptionalParameter(path) || [path]) this.#node.insert(method, result, handler);
  }
  match(method, path) {
    return this.#node.search(method, path);
  }
};

// node_modules/hono/dist/hono.js
var Hono3 = class extends Hono {
  /**
  * Creates an instance of the Hono class.
  *
  * @param options - Optional configuration options for the Hono instance.
  */
  constructor(options = {}) {
    super(options);
    this.router = options.router ?? new SmartRouter({ routers: [new RegExpRouter(), new TrieRouter()] });
  }
};

// node_modules/hono/dist/adapter/cloudflare-pages/handler.js
var handle = (app2) => (eventContext) => {
  return app2.fetch(eventContext.request, {
    ...eventContext.env,
    eventContext
  }, {
    waitUntil: eventContext.waitUntil,
    passThroughOnException: eventContext.passThroughOnException,
    props: {}
  });
};

// node_modules/jose/dist/webapi/lib/buffer_utils.js
var encoder = new TextEncoder();
var decoder = new TextDecoder();
var strictDecoder = new TextDecoder("utf-8", { fatal: true });
var UINT32_RANGE = 2 ** 32;
function concat(...buffers) {
  const size = buffers.reduce((acc, { length }) => acc + length, 0), buf = new Uint8Array(size);
  let i = 0;
  for (const buffer of buffers)
    buf.set(buffer, i), i += buffer.length;
  return buf;
}
var NON_ASCII = /[^\x00-\x7f]/;
function encode(string) {
  if (typeof string == "string" && string.length >= 128) {
    if (NON_ASCII.test(string))
      throw new TypeError("non-ASCII string encountered in encode()");
    return encoder.encode(string);
  }
  const bytes = new Uint8Array(string.length);
  for (let i = 0; i < string.length; i++) {
    const code = string.charCodeAt(i);
    if (code > 127)
      throw new TypeError("non-ASCII string encountered in encode()");
    bytes[i] = code;
  }
  return bytes;
}
function encodeBase64(input, url = false) {
  if (Uint8Array.prototype.toBase64)
    return input.toBase64({ alphabet: url ? "base64url" : "base64", omitPadding: url });
  const CHUNK_SIZE = 32768, arr = [];
  for (let i = 0; i < input.length; i += CHUNK_SIZE)
    arr.push(String.fromCharCode.apply(null, input.subarray(i, i + CHUNK_SIZE)));
  const encoded = btoa(arr.join(""));
  return url ? encoded.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_") : encoded;
}
function decodeBase64(encoded, url = false) {
  if (Uint8Array.fromBase64)
    return Uint8Array.fromBase64(encoded, { alphabet: url ? "base64url" : "base64" });
  if (url) {
    if (encoded.includes("+") || encoded.includes("/"))
      throw new TypeError("Invalid base64url");
    encoded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  }
  const binary = atob(encoded), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// node_modules/jose/dist/webapi/util/errors.js
var JOSEError = class extends Error {
  static code = "ERR_JOSE_GENERIC";
  code = "ERR_JOSE_GENERIC";
  constructor(message2, options) {
    super(message2, options), this.name = this.constructor.name, Error.captureStackTrace?.(this, this.constructor);
  }
};
var JWTClaimValidationFailed = class extends JOSEError {
  static code = "ERR_JWT_CLAIM_VALIDATION_FAILED";
  code = "ERR_JWT_CLAIM_VALIDATION_FAILED";
  claim;
  reason;
  payload;
  constructor(message2, payload, claim = "unspecified", reason = "unspecified") {
    super(message2, { cause: { claim, reason, payload } }), this.claim = claim, this.reason = reason, this.payload = payload;
  }
};
var JWTExpired = class extends JOSEError {
  static code = "ERR_JWT_EXPIRED";
  code = "ERR_JWT_EXPIRED";
  claim;
  reason;
  payload;
  constructor(message2, payload, claim = "unspecified", reason = "unspecified") {
    super(message2, { cause: { claim, reason, payload } }), this.claim = claim, this.reason = reason, this.payload = payload;
  }
};
var JOSEAlgNotAllowed = class extends JOSEError {
  static code = "ERR_JOSE_ALG_NOT_ALLOWED";
  code = "ERR_JOSE_ALG_NOT_ALLOWED";
};
var JOSENotSupported = class extends JOSEError {
  static code = "ERR_JOSE_NOT_SUPPORTED";
  code = "ERR_JOSE_NOT_SUPPORTED";
};
var JWSInvalid = class extends JOSEError {
  static code = "ERR_JWS_INVALID";
  code = "ERR_JWS_INVALID";
};
var JWTInvalid = class extends JOSEError {
  static code = "ERR_JWT_INVALID";
  code = "ERR_JWT_INVALID";
};
var JWSSignatureVerificationFailed = class extends JOSEError {
  static code = "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";
  code = "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";
  constructor(message2 = "signature verification failed", options) {
    super(message2, options);
  }
};

// node_modules/jose/dist/webapi/util/base64url.js
var invalid = "The input to be decoded is not correctly encoded.";
function decode(input) {
  try {
    return decodeBase64(typeof input == "string" ? input : decoder.decode(input), true);
  } catch (cause) {
    throw new TypeError(invalid, { cause });
  }
}
function encode2(input) {
  return encodeBase64(typeof input == "string" ? encoder.encode(input) : input, true);
}

// node_modules/jose/dist/webapi/lib/validate.js
function isObject(input) {
  if (typeof input != "object" || input === null || Object.prototype.toString.call(input) !== "[object Object]")
    return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}
function isDisjoint(...headers) {
  const parameters = /* @__PURE__ */ new Set();
  for (const header of headers)
    if (header)
      for (const parameter of Object.keys(header)) {
        if (parameters.has(parameter))
          return false;
        parameters.add(parameter);
      }
  return true;
}
function assertNotSet(value, name) {
  if (value !== void 0)
    throw new TypeError(`${name} can only be called once`);
}
function decodeBase64url(value, label, ErrorClass) {
  try {
    return decode(value);
  } catch (cause) {
    throw new ErrorClass(`Failed to base64url decode the ${label}`, { cause });
  }
}
function encodeAsciiMember(value, label, ErrorClass) {
  try {
    return encode(value);
  } catch (cause) {
    throw new ErrorClass(`The ${label} is not a valid base64url string`, { cause });
  }
}
function parseJoseHeader(encodedProtectedHeader, ErrorClass, message2) {
  let parsed;
  try {
    parsed = JSON.parse(strictDecoder.decode(decode(encodedProtectedHeader)));
  } catch (cause) {
    throw new ErrorClass(message2, { cause });
  }
  if (!isObject(parsed))
    throw new ErrorClass(message2);
  return parsed;
}
var JWS_RECOGNIZED = { __proto__: null, b64: true };
function validateAlgorithms(option, algorithms) {
  if (algorithms !== void 0 && (!Array.isArray(algorithms) || algorithms.some((s) => typeof s != "string")))
    throw new TypeError(`"${option}" option must be an array of strings`);
  return algorithms === void 0 ? void 0 : new Set(algorithms);
}
function validateCritDuplicates(Err, protectedHeader) {
  const { crit } = protectedHeader ?? {};
  if (Array.isArray(crit) && new Set(crit).size !== crit.length)
    throw new Err('"crit" (Critical) Header Parameter MUST NOT contain duplicate values');
}
function validateCrit(Err, recognizedDefault, recognizedOption, protectedHeader, joseHeader) {
  if (joseHeader.crit !== void 0 && protectedHeader?.crit === void 0)
    throw new Err('"crit" (Critical) Header Parameter MUST be integrity protected');
  if (!protectedHeader || protectedHeader.crit === void 0)
    return [];
  if (!Array.isArray(protectedHeader.crit) || protectedHeader.crit.length === 0 || protectedHeader.crit.some((input) => typeof input != "string" || input.length === 0))
    throw new Err('"crit" (Critical) Header Parameter MUST be an array of non-empty strings when present');
  const recognized = recognizedOption === void 0 ? recognizedDefault : { __proto__: null, ...recognizedOption, ...recognizedDefault };
  for (const parameter of protectedHeader.crit) {
    if (!(parameter in recognized))
      throw new JOSENotSupported(`Extension Header Parameter "${parameter}" is not recognized`);
    if (!Object.hasOwn(joseHeader, parameter) || joseHeader[parameter] === void 0)
      throw new Err(`Extension Header Parameter "${parameter}" is missing`);
    if (recognized[parameter] && (!Object.hasOwn(protectedHeader, parameter) || protectedHeader[parameter] === void 0))
      throw new Err(`Extension Header Parameter "${parameter}" MUST be integrity protected`);
  }
  return protectedHeader.crit;
}
function validateB64(protectedHeader, extensions) {
  if (extensions.includes("b64")) {
    const b64 = protectedHeader.b64;
    if (typeof b64 != "boolean")
      throw new JWSInvalid('The "b64" (base64url-encode payload) Header Parameter must be a boolean');
    return b64;
  }
  return true;
}
function serializeJoseHeader(Err, header) {
  let serialized, parsed;
  try {
    serialized = JSON.stringify(header), parsed = JSON.parse(serialized);
  } catch (cause) {
    throw new Err("JOSE Header is not valid JSON", { cause });
  }
  if (!isObject(parsed))
    throw new Err("JOSE Header is not a JSON object");
  return [parsed, serialized];
}

// node_modules/jose/dist/webapi/lib/key.js
var tag = (key) => key[Symbol.toStringTag];
var jwkMatchesOp = (entry, key, usage) => {
  const { alg } = entry;
  if (key.use !== void 0) {
    const expected = usage === "sign" || usage === "verify" ? "sig" : "enc";
    if (key.use !== expected)
      throw new TypeError(`Invalid key for this operation, its "use" must be "${expected}" when present`);
  }
  if (key.alg !== void 0 && key.alg !== alg)
    throw new TypeError(`Invalid key for this operation, its "alg" must be "${alg}" when present`);
  if (Array.isArray(key.key_ops)) {
    const expectedKeyOp = usage === "encrypt" || usage === "decrypt" ? entry.ops?.[usage === "encrypt" ? 0 : 1] : usage;
    if (expectedKeyOp && !key.key_ops.includes(expectedKeyOp))
      throw new TypeError(`Invalid key for this operation, its "key_ops" must include "${expectedKeyOp}" when present`);
  }
};
async function prepareKey(entry, key, usage) {
  const { alg, secret } = entry, requiresPrivateKey = usage === "decrypt" || usage === "sign";
  if (secret && key instanceof Uint8Array)
    return key;
  let normalized, keyObject;
  if (isObject(key)) {
    if (normalized = normalizeJwk(key), typeof normalized.kty != "string")
      throw invalidKeyType(alg, key, secret);
    if (!(secret ? normalized.kty === "oct" && typeof normalized.k == "string" : normalized.kty !== "oct" && (requiresPrivateKey ? normalized.kty === "AKP" && typeof normalized.priv == "string" || typeof normalized.d == "string" : normalized.d === void 0 && normalized.priv === void 0)))
      throw new TypeError(secret ? 'JSON Web Key for symmetric algorithms must have JWK "kty" (Key Type) equal to "oct" and the JWK "k" (Key Value) present' : `JSON Web Key for this operation must be a ${requiresPrivateKey ? "private" : "public"} JWK`);
    if (jwkMatchesOp(entry, normalized, usage), normalized.kty === "oct")
      return decode(normalized.k);
    if (!Object.isFrozen(key)) {
      const { key_ops } = key;
      Array.isArray(key_ops) && Object.freeze(key_ops), Object.freeze(key);
    }
  } else {
    if (!isKeyLike(key))
      throw invalidKeyType(alg, key, secret);
    const expectedType = secret ? "secret" : requiresPrivateKey ? "private" : "public";
    if (key.type !== expectedType && (secret || ["secret", "public", "private"].includes(key.type)))
      throw new TypeError(`${tag(key)} instances must be of type "${expectedType}" for the ${alg} algorithm`);
    if (isCryptoKey(key))
      return key;
    if (keyObject = key, keyObject.type === "secret")
      return keyObject.export();
  }
  cache ||= /* @__PURE__ */ new WeakMap();
  const cacheKey = key;
  let cached = cache.get(cacheKey);
  if (cached?.[alg])
    return cached[alg];
  if (cached || cache.set(cacheKey, cached = {}), keyObject && typeof keyObject.toCryptoKey == "function") {
    const isPublic = keyObject.type === "public", crv = nist[keyObject.asymmetricKeyDetails?.namedCurve], params = entry.resolve?.({ crv, asymmetricKeyType: keyObject.asymmetricKeyType }) ?? entry.subtle;
    return cached[alg] = keyObject.toCryptoKey(params, isPublic, entry.usages[isPublic ? 0 : 1]);
  }
  return normalized ??= keyObject.export({ format: "jwk" }), normalized.alg = alg, cached[alg] = await jwkToKey(entry, normalized);
}
var cache;
var nist = {
  __proto__: null,
  prime256v1: "P-256",
  secp384r1: "P-384",
  secp521r1: "P-521"
};
var isCryptoKey = (key) => {
  if (key?.[Symbol.toStringTag] === "CryptoKey")
    return true;
  try {
    return key instanceof CryptoKey;
  } catch {
    return false;
  }
};
var isKeyObject = (key) => key?.[Symbol.toStringTag] === "KeyObject";
var isKeyLike = (key) => isCryptoKey(key) || isKeyObject(key);
function message(msg, actual, ...types) {
  if (types.length > 2) {
    const last = types.pop();
    msg += `one of type ${types.join(", ")}, or ${last}.`;
  } else types.length === 2 ? msg += `one of type ${types[0]} or ${types[1]}.` : msg += `of type ${types[0]}.`;
  return actual == null ? msg += ` Received ${actual}` : typeof actual == "function" && actual.name ? msg += ` Received function ${actual.name}` : typeof actual == "object" && actual != null && actual.constructor?.name && (msg += ` Received an instance of ${actual.constructor.name}`), msg;
}
function invalidKeyType(alg, actual, secret) {
  const types = ["CryptoKey", "KeyObject", "JSON Web Key"];
  return secret && types.push("Uint8Array"), new TypeError(message(`Key for the ${alg} algorithm must be `, actual, ...types));
}
var unusable = (name, prop = "algorithm.name") => new TypeError(`CryptoKey does not support this operation, its ${prop} must be ${name}`);
function checkUsage(key, usage) {
  if (usage && !key.usages.includes(usage))
    throw new TypeError(`CryptoKey does not support this operation, its usages must include ${usage}.`);
}
function checkModulusLength(alg, key) {
  const { modulusLength } = key.algorithm;
  if (typeof modulusLength != "number" || modulusLength < 2048)
    throw new TypeError(`${alg} requires key modulusLength to be 2048 bits or larger`);
}
function checkCryptoKey(key, expected, usage) {
  const algorithm = key.algorithm;
  if (algorithm.name !== expected.name)
    throw unusable(expected.name);
  if (expected.hash && algorithm.hash?.name !== expected.hash)
    throw unusable(expected.hash, "algorithm.hash");
  if (expected.namedCurve && algorithm.namedCurve !== expected.namedCurve)
    throw unusable(expected.namedCurve, "algorithm.namedCurve");
  if (expected.length !== void 0 && algorithm.length !== expected.length)
    throw unusable(expected.length, "algorithm.length");
  checkUsage(key, usage);
}
function snapshotJwk(jwk) {
  return { __proto__: null, ...jwk };
}
function normalizeJwk(jwk) {
  const normalized = snapshotJwk(jwk);
  if (normalized.ext !== void 0 && typeof normalized.ext != "boolean")
    throw new TypeError('"ext" (Extractable) Parameter must be a boolean');
  if (normalized.key_ops !== void 0) {
    const value = normalized.key_ops, keyOps = Array.isArray(value) ? [...value] : void 0;
    if (!keyOps || keyOps.some((operation) => typeof operation != "string") || new Set(keyOps).size !== keyOps.length)
      throw new TypeError('"key_ops" (Key Operations) Parameter must be an array of unique strings');
    normalized.key_ops = keyOps;
  }
  return normalized;
}
async function jwkToKey(entry, jwk, extractable) {
  if (!entry.kty.includes(jwk.kty))
    throw new JOSENotSupported('Invalid or unsupported JWK "alg" (Algorithm) Parameter value');
  const algorithm = entry.resolve?.({ kty: jwk.kty, crv: jwk.crv }) ?? entry.subtle, isPrivate = !!(jwk.d || jwk.priv), keyData = { ...jwk, ext: extractable ?? jwk.ext };
  return keyData.kty !== "AKP" && delete keyData.alg, delete keyData.use, crypto.subtle.importKey("jwk", keyData, algorithm, keyData.ext ?? !isPrivate, jwk.key_ops ?? entry.usages[isPrivate ? 1 : 0]);
}
async function rawKey(key, expected, usage, extractable = false) {
  return key instanceof Uint8Array && (key = await crypto.subtle.importKey("raw", key, expected, extractable, [usage])), checkCryptoKey(key, expected, usage), key;
}

// node_modules/jose/dist/webapi/lib/key_descriptor.js
function table(entries) {
  const out = { __proto__: null };
  for (const alg in entries)
    out[alg] = { ...entries[alg], alg };
  return out;
}

// node_modules/jose/dist/webapi/lib/jws_algorithms.js
var sig = [["verify"], ["sign"]];
function hmac(bits) {
  const subtle = { name: "HMAC", hash: `SHA-${bits}` };
  return { kty: ["oct"], secret: true, subtle, signing: subtle, usages: sig };
}
function rsa(bits, saltLength) {
  const subtle = { name: saltLength ? "RSA-PSS" : "RSASSA-PKCS1-v1_5", hash: `SHA-${bits}` };
  return {
    kty: ["RSA"],
    subtle,
    signing: saltLength ? { ...subtle, saltLength } : subtle,
    usages: sig,
    minRsaBits: 2048
  };
}
function ecdsa(crv, bits) {
  return {
    kty: ["EC"],
    crv,
    subtle: { name: "ECDSA", namedCurve: crv },
    signing: { name: "ECDSA", hash: `SHA-${bits}` },
    usages: sig
  };
}
function eddsa() {
  const subtle = { name: "Ed25519" };
  return {
    kty: ["OKP"],
    crv: "Ed25519",
    subtle,
    signing: subtle,
    usages: sig
  };
}
function mldsa(parameterSet) {
  const subtle = { name: `ML-DSA-${parameterSet}` };
  return {
    kty: ["AKP"],
    subtle,
    signing: subtle,
    usages: sig
  };
}
var JWS = table({
  HS256: hmac(256),
  HS384: hmac(384),
  HS512: hmac(512),
  RS256: rsa(256),
  RS384: rsa(384),
  RS512: rsa(512),
  PS256: rsa(256, 32),
  PS384: rsa(384, 48),
  PS512: rsa(512, 64),
  ES256: ecdsa("P-256", 256),
  ES384: ecdsa("P-384", 384),
  ES512: ecdsa("P-521", 512),
  EdDSA: eddsa(),
  Ed25519: eddsa(),
  "ML-DSA-44": mldsa(44),
  "ML-DSA-65": mldsa(65),
  "ML-DSA-87": mldsa(87)
});
function jwsAlgorithm(alg) {
  const entry = typeof alg == "string" ? JWS[alg] : void 0;
  if (!entry)
    throw new JOSENotSupported(`alg ${alg} is not supported either by JOSE or your javascript runtime`);
  return entry;
}

// node_modules/jose/dist/webapi/lib/jws_verify.js
function prepareVerify(options) {
  return [options && validateAlgorithms("algorithms", options.algorithms), options?.crit];
}
function parseProtectedHeader(encodedProtectedHeader) {
  return encodedProtectedHeader === void 0 ? {} : parseJoseHeader(encodedProtectedHeader, JWSInvalid, "JWS Protected Header is invalid");
}
function encodeCompactUnencodedPayload(payload) {
  try {
    return encode(payload);
  } catch (cause) {
    throw new JWSInvalid("JWS Compact Serialization payload must use only ASCII characters", {
      cause
    });
  }
}
async function verifySignature(jws, shared, key, encodeUnencodedPayload, parsedProtected) {
  const { protected: encodedProtectedHeader, header, payload: inputPayload } = jws, protectedHeader = parsedProtected ?? parseProtectedHeader(encodedProtectedHeader);
  if (!isDisjoint(protectedHeader, header))
    throw new JWSInvalid("JWS Protected and JWS Unprotected Header Parameter names must be disjoint");
  const joseHeader = { ...protectedHeader, ...header }, b64 = validateB64(protectedHeader, validateCrit(JWSInvalid, JWS_RECOGNIZED, shared[1], protectedHeader, joseHeader)), { alg } = joseHeader;
  if (typeof alg != "string" || !alg)
    throw new JWSInvalid('JWS "alg" (Algorithm) Header Parameter missing or invalid');
  if (shared[0] && !shared[0].has(alg))
    throw new JOSEAlgNotAllowed('"alg" (Algorithm) Header Parameter value not allowed');
  if (b64) {
    if (typeof inputPayload != "string")
      throw new JWSInvalid("JWS Payload must be a string");
  } else if (typeof inputPayload != "string" && !(inputPayload instanceof Uint8Array))
    throw new JWSInvalid("JWS Payload must be a string or an Uint8Array instance");
  const signingPayload = b64 || typeof inputPayload != "string" ? inputPayload : encodeUnencodedPayload(inputPayload);
  let resolvedKey = false;
  typeof key == "function" && (key = await key(protectedHeader, jws), resolvedKey = true);
  const entry = jwsAlgorithm(alg), signingInput = concat(encodedProtectedHeader !== void 0 ? encode(encodedProtectedHeader) : new Uint8Array(), encode("."), typeof signingPayload == "string" ? shared[2] ??= encodeAsciiMember(signingPayload, "payload", JWSInvalid) : signingPayload), signature = decodeBase64url(jws.signature, "signature", JWSInvalid), verificationKey = await prepareKey(entry, key, "verify"), cryptoKey = await rawKey(verificationKey, entry.subtle, "verify");
  entry.minRsaBits && checkModulusLength(entry.alg, cryptoKey);
  let verified = false;
  try {
    verified = await crypto.subtle.verify(entry.signing, cryptoKey, signature, signingInput);
  } catch (cause) {
    throw new JWSSignatureVerificationFailed(void 0, { cause });
  }
  if (!verified)
    throw new JWSSignatureVerificationFailed();
  const result = { payload: typeof signingPayload == "string" ? decodeBase64url(signingPayload, "payload", JWSInvalid) : signingPayload };
  return encodedProtectedHeader !== void 0 && (result.protectedHeader = protectedHeader), header !== void 0 && (result.unprotectedHeader = header), resolvedKey ? [{ ...result, key: verificationKey }, b64] : [result, b64];
}
async function verifyCompact(jws, shared, key) {
  if (jws instanceof Uint8Array && (jws = decoder.decode(jws)), typeof jws != "string")
    throw new JWSInvalid("Compact JWS must be a string or Uint8Array");
  const { 0: protectedHeader, 1: payload, 2: signature, length } = jws.split(".");
  if (length !== 3)
    throw new JWSInvalid("Invalid Compact JWS");
  return verifySignature({ payload, protected: protectedHeader, signature }, shared, key, encodeCompactUnencodedPayload);
}

// node_modules/jose/dist/webapi/lib/jwt_claims_set.js
var epoch = (date) => Math.floor(date.getTime() / 1e3);
var multipliers = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  y: 31557600
};
var REGEX = /^(\+|\-)? ?(\d+|\d+\.\d+) ?(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)(?: (ago|from now))?$/i;
var checkFailed = "check_failed";
function invalidDuration() {
  throw new TypeError("Invalid time period format");
}
function secs(str) {
  typeof str != "string" && invalidDuration();
  const matched = REGEX.exec(str);
  (!matched || matched[4] && matched[1]) && invalidDuration();
  const value = parseFloat(matched[2]), durationSeconds = Math.round(value * multipliers[matched[3][0].toLowerCase()]);
  return Number.isFinite(durationSeconds) || invalidDuration(), matched[1] === "-" || matched[4] === "ago" ? -durationSeconds : durationSeconds;
}
function validateInput(label, input) {
  if (!Number.isFinite(input))
    throw new TypeError(`Invalid ${label} input`);
  return input;
}
function validateStringClaim(claim, value) {
  if (typeof value != "string")
    throw new TypeError(`"${claim}" claim must be a string`);
}
function validateAudienceClaim(value) {
  if (typeof value != "string" && (!Array.isArray(value) || Array.from(value).some((member) => typeof member != "string")))
    throw new TypeError('"aud" claim must be a string or an array of strings');
}
function numericDate(value, label) {
  return typeof value == "number" ? validateInput(label, value) : value instanceof Date ? validateInput(label, epoch(value)) : epoch(/* @__PURE__ */ new Date()) + secs(value);
}
var normalizeTyp = (value) => {
  const normalized = value.toLowerCase();
  return value.includes("/") ? normalized : `application/${normalized}`;
};
var checkAudiencePresence = (audPayload, audOption) => typeof audPayload == "string" ? audOption.includes(audPayload) : Array.isArray(audPayload) ? audOption.some((aud) => audPayload.includes(aud)) : false;
function validateNumericDate(claimsSet, claim, required = false) {
  const value = claimsSet[claim];
  if (!(value === void 0 && !required)) {
    if (typeof value != "number")
      throw new JWTClaimValidationFailed(`"${claim}" claim must be a number`, claimsSet, claim, "invalid");
    return value;
  }
}
function unexpectedClaim(claimsSet, claim) {
  throw new JWTClaimValidationFailed(`unexpected "${claim}" claim value`, claimsSet, claim, checkFailed);
}
function validateClaimsSet(protectedHeader, claimsSetBytes, options = {}) {
  let claimsSet;
  try {
    claimsSet = JSON.parse(strictDecoder.decode(claimsSetBytes));
  } catch (cause) {
    throw new JWTInvalid("JWT Claims Set must be a top-level JSON object", { cause });
  }
  if (!isObject(claimsSet))
    throw new JWTInvalid("JWT Claims Set must be a top-level JSON object");
  const { typ } = options;
  if (typ !== void 0 && (typeof protectedHeader.typ != "string" || normalizeTyp(protectedHeader.typ) !== normalizeTyp(typ)))
    throw new JWTClaimValidationFailed('unexpected "typ" JWT header value', claimsSet, "typ", checkFailed);
  const { requiredClaims = [], issuer, subject, audience, maxTokenAge } = options, presenceCheck = [...requiredClaims];
  maxTokenAge !== void 0 && presenceCheck.push("iat"), audience !== void 0 && presenceCheck.push("aud"), subject !== void 0 && presenceCheck.push("sub"), issuer !== void 0 && presenceCheck.push("iss");
  for (const claim of new Set(presenceCheck.reverse()))
    if (!Object.hasOwn(claimsSet, claim))
      throw new JWTClaimValidationFailed(`missing required "${claim}" claim`, claimsSet, claim, "missing");
  issuer !== void 0 && !(Array.isArray(issuer) ? issuer : [issuer]).includes(claimsSet.iss) && unexpectedClaim(claimsSet, "iss"), subject !== void 0 && claimsSet.sub !== subject && unexpectedClaim(claimsSet, "sub"), audience !== void 0 && !checkAudiencePresence(claimsSet.aud, typeof audience == "string" ? [audience] : audience) && unexpectedClaim(claimsSet, "aud");
  const { clockTolerance } = options;
  let tolerance = 0;
  if (typeof clockTolerance == "string")
    tolerance = secs(clockTolerance);
  else if (clockTolerance !== void 0) {
    if (typeof clockTolerance != "number")
      throw new TypeError("Invalid clockTolerance option type");
    tolerance = clockTolerance;
  }
  if (validateInput("clockTolerance option", tolerance), tolerance < 0)
    throw new TypeError("Invalid clockTolerance option input");
  const { currentDate } = options, now = validateInput("currentDate option", epoch(currentDate === void 0 ? /* @__PURE__ */ new Date() : currentDate)), iat = validateNumericDate(claimsSet, "iat", maxTokenAge !== void 0), nbf = validateNumericDate(claimsSet, "nbf");
  if (nbf !== void 0 && nbf > now + tolerance)
    throw new JWTClaimValidationFailed('"nbf" claim timestamp check failed', claimsSet, "nbf", checkFailed);
  const exp = validateNumericDate(claimsSet, "exp");
  if (exp !== void 0 && exp <= now - tolerance)
    throw new JWTExpired('"exp" claim timestamp check failed', claimsSet, "exp", checkFailed);
  if (maxTokenAge !== void 0) {
    const age = now - iat, max = validateInput("maxTokenAge option", typeof maxTokenAge == "number" ? maxTokenAge : secs(maxTokenAge));
    if (age - tolerance > max)
      throw new JWTExpired('"iat" claim timestamp check failed (too far in the past)', claimsSet, "iat", checkFailed);
    if (age < -tolerance)
      throw new JWTClaimValidationFailed('"iat" claim timestamp check failed (it should be in the past)', claimsSet, "iat", checkFailed);
  }
  return claimsSet;
}
var producerClaimsSets;
function producerClaimsSet(producer) {
  return producerClaimsSets.get(producer);
}
function jwtClaimsSetBytes(producer) {
  const claimsSet = producerClaimsSet(producer);
  for (const claim of ["iat", "nbf", "exp"]) {
    const value = claimsSet[claim];
    if (typeof value == "number" && !Number.isFinite(value))
      throw new TypeError(`"${claim}" claim must be a finite number`);
  }
  return encoder.encode(JSON.stringify(claimsSet));
}
var JWTClaimsBuilder = class {
  constructor(claimsSet = {}) {
    if (!isObject(claimsSet))
      throw new TypeError("JWT Claims Set MUST be an object");
    (producerClaimsSets ||= /* @__PURE__ */ new WeakMap()).set(this, structuredClone(claimsSet));
  }
  setIssuer(value) {
    return validateStringClaim("iss", value), producerClaimsSet(this).iss = value, this;
  }
  setSubject(value) {
    return validateStringClaim("sub", value), producerClaimsSet(this).sub = value, this;
  }
  setAudience(value) {
    return validateAudienceClaim(value), producerClaimsSet(this).aud = value, this;
  }
  setJti(value) {
    return validateStringClaim("jti", value), producerClaimsSet(this).jti = value, this;
  }
  setNotBefore(value) {
    return producerClaimsSet(this).nbf = numericDate(value, "setNotBefore"), this;
  }
  setExpirationTime(value) {
    return producerClaimsSet(this).exp = numericDate(value, "setExpirationTime"), this;
  }
  setIssuedAt(value) {
    const claimsSet = producerClaimsSet(this);
    return value === void 0 ? claimsSet.iat = epoch(/* @__PURE__ */ new Date()) : typeof value == "string" ? claimsSet.iat = validateInput("setIssuedAt", epoch(/* @__PURE__ */ new Date()) + secs(value)) : claimsSet.iat = numericDate(value, "setIssuedAt"), this;
  }
};

// node_modules/jose/dist/webapi/jwt/verify.js
async function jwtVerify(jwt, key, options) {
  const [verified, b64] = await verifyCompact(jwt, prepareVerify(options), key);
  if (!b64)
    throw new JWTInvalid("JWTs MUST NOT use unencoded payload");
  const payload = validateClaimsSet(verified.protectedHeader, verified.payload, options);
  return { ...verified, payload };
}

// node_modules/jose/dist/webapi/lib/jws_sign.js
async function createSignature(input, key, rejectUnencoded) {
  let [payload, protectedHeader, unprotectedHeader, crit] = input, encodedProtectedHeader = "";
  if (protectedHeader !== void 0) {
    const normalized = serializeJoseHeader(JWSInvalid, protectedHeader);
    protectedHeader = normalized[0], encodedProtectedHeader = encode2(normalized[1]);
  }
  if (unprotectedHeader !== void 0 && (unprotectedHeader = serializeJoseHeader(JWSInvalid, unprotectedHeader)[0]), !protectedHeader && !unprotectedHeader)
    throw new JWSInvalid("either setProtectedHeader or setUnprotectedHeader must be called before #sign()");
  if (!isDisjoint(protectedHeader, unprotectedHeader))
    throw new JWSInvalid("JWS Protected and JWS Unprotected Header Parameter names must be disjoint");
  const joseHeader = { ...protectedHeader, ...unprotectedHeader };
  validateCritDuplicates(JWSInvalid, protectedHeader);
  const b64 = validateB64(protectedHeader, validateCrit(JWSInvalid, JWS_RECOGNIZED, crit, protectedHeader, joseHeader));
  b64 || rejectUnencoded?.();
  const { alg } = joseHeader;
  if (typeof alg != "string" || !alg)
    throw new JWSInvalid('JWS "alg" (Algorithm) Header Parameter missing or invalid');
  const entry = jwsAlgorithm(alg);
  let encodedPayload = "", signingPayload = payload, signingInput;
  if (b64) {
    const encodedPayloadCache = input[4];
    encodedPayloadCache ? (encodedPayload = encodedPayloadCache[0] ??= encode2(payload), signingPayload = encodedPayloadCache[1] ??= encode(encodedPayload)) : (encodedPayload = encode2(payload), signingInput = encoder.encode(`${encodedProtectedHeader}.${encodedPayload}`));
  }
  signingInput ??= concat(encode(encodedProtectedHeader), encode("."), signingPayload);
  const signingKey = await rawKey(await prepareKey(entry, key, "sign"), entry.subtle, "sign");
  entry.minRsaBits && checkModulusLength(entry.alg, signingKey);
  const jws = {
    signature: encode2(new Uint8Array(await crypto.subtle.sign(entry.signing, signingKey, signingInput))),
    payload: encodedPayload
  };
  return protectedHeader && (jws.protected = encodedProtectedHeader), unprotectedHeader && (jws.header = unprotectedHeader), [jws, b64];
}
async function createCompactSignature(payload, protectedHeader, crit, key, rejectUnencoded) {
  const [jws] = await createSignature([payload, protectedHeader, void 0, crit], key, rejectUnencoded);
  return `${jws.protected}.${jws.payload}.${jws.signature}`;
}

// node_modules/jose/dist/webapi/jwt/sign.js
var SignJWT_base = JWTClaimsBuilder;
var SignJWT = class extends SignJWT_base {
  #protectedHeader;
  setProtectedHeader(protectedHeader) {
    return assertNotSet(this.#protectedHeader, "setProtectedHeader"), this.#protectedHeader = protectedHeader, this;
  }
  async sign(key, options) {
    return createCompactSignature(jwtClaimsSetBytes(this), this.#protectedHeader, options?.crit, key, () => {
      throw new JWTInvalid("JWTs MUST NOT use unencoded payload");
    });
  }
};

// functions/api/services/crypto.ts
var PBKDF2_ITERATIONS = 1e5;
var KEY_LEN_BYTES = 32;
function bufferToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}
function hexToBuffer(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}
async function hashPassword(password) {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256"
    },
    keyMaterial,
    KEY_LEN_BYTES * 8
  );
  const saltHex = bufferToHex(salt.buffer);
  const hashHex = bufferToHex(derivedBits);
  return `${saltHex}:${hashHex}`;
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
async function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [saltHex, expectedHashHex] = parts;
  if (!saltHex || saltHex.length % 2 !== 0 || !expectedHashHex) return false;
  const salt = hexToBuffer(saltHex);
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256"
    },
    keyMaterial,
    KEY_LEN_BYTES * 8
  );
  const actualHashHex = bufferToHex(derivedBits);
  return timingSafeEqual(actualHashHex, expectedHashHex);
}
var DEFAULT_DEV_JWT_SECRET = "english-word-dev-secret-key-32chars-min!!";
var hasWarnedMissingJwtSecret = false;
function isLocalRequestUrl(requestUrl) {
  if (!requestUrl) return true;
  try {
    const { hostname } = new URL(requestUrl);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}
function resolveJwtSecret(secret, options = {}) {
  const trimmed = typeof secret === "string" ? secret.trim() : "";
  if (trimmed) {
    return trimmed;
  }
  const allowDevFallback = options.allowDevFallback ?? true;
  if (!allowDevFallback) {
    throw new Error("JWT_SECRET environment variable is required in production");
  }
  if (!hasWarnedMissingJwtSecret) {
    hasWarnedMissingJwtSecret = true;
    console.warn("[Security] JWT_SECRET is not set; using development fallback secret for localhost only.");
  }
  return DEFAULT_DEV_JWT_SECRET;
}
async function signJwt(payload, secret, expiresIn = "7d", options) {
  const resolvedSecret = resolveJwtSecret(secret, options);
  const secretKey = new TextEncoder().encode(resolvedSecret);
  return new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(expiresIn).sign(secretKey);
}
async function verifyJwt(token, secret, options) {
  const resolvedSecret = resolveJwtSecret(secret, options);
  try {
    const secretKey = new TextEncoder().encode(resolvedSecret);
    const { payload } = await jwtVerify(token, secretKey);
    return payload;
  } catch {
    return null;
  }
}

// functions/api/middleware/auth.ts
async function authMiddleware(c, next) {
  const authHeader = c.req.header("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ error: "UNAUTHORIZED", message: "\u8BF7\u5148\u767B\u5F55" }, 401);
  }
  const token = authHeader.substring(7).trim();
  const secret = c.env.JWT_SECRET;
  const allowDevFallback = isLocalRequestUrl(c.req.url);
  let user;
  try {
    user = await verifyJwt(token, secret, { allowDevFallback });
  } catch {
    return c.json(
      { error: "SERVER_CONFIG_ERROR", message: "\u670D\u52A1\u7AEF\u672A\u6B63\u786E\u914D\u7F6E JWT_SECRET\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458" },
      500
    );
  }
  if (!user) {
    return c.json({ error: "INVALID_TOKEN", message: "\u767B\u5F55\u6001\u65E0\u6548\u6216\u5DF2\u8FC7\u671F" }, 401);
  }
  c.set("user", user);
  await next();
}
function requireRole(...allowedRoles) {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) {
      return c.json({ error: "UNAUTHORIZED", message: "\u8BF7\u5148\u767B\u5F55" }, 401);
    }
    if (!allowedRoles.includes(user.role)) {
      return c.json({ error: "FORBIDDEN", message: "\u65E0\u6743\u9650\u8BBF\u95EE\u8BE5\u8D44\u6E90" }, 403);
    }
    await next();
  };
}

// functions/api/routes/auth.ts
var authRouter = new Hono3();
async function ensureAdminUser(db) {
  const existing = await db.prepare("SELECT id FROM users WHERE username = ?").bind("admin").first();
  if (!existing) {
    const adminId = crypto.randomUUID();
    const passwordHash = await hashPassword("P@ss=w0rd");
    const now = Date.now();
    await db.prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(adminId, "admin", "\u7CFB\u7EDF\u7BA1\u7406\u5458", passwordHash, "admin", now, now).run();
  }
}
authRouter.post("/login", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { username, password } = body;
  if (!username || !password) {
    return c.json({ error: "BAD_REQUEST", message: "\u7528\u6237\u540D\u548C\u5BC6\u7801\u4E0D\u80FD\u4E3A\u7A7A" }, 400);
  }
  const db = c.env.DB;
  if (!db) {
    return c.json({ error: "DB_ERROR", message: "\u6570\u636E\u5E93\u672A\u8FDE\u63A5" }, 500);
  }
  if (username === "admin") {
    await ensureAdminUser(db);
  }
  const user = await db.prepare("SELECT id, username, display_name, password_hash, role FROM users WHERE username = ?").bind(username.trim()).first();
  if (!user) {
    return c.json({ error: "INVALID_CREDENTIALS", message: "\u7528\u6237\u540D\u6216\u5BC6\u7801\u9519\u8BEF" }, 401);
  }
  const isMatch = await verifyPassword(password, user.password_hash);
  if (!isMatch) {
    return c.json({ error: "INVALID_CREDENTIALS", message: "\u7528\u6237\u540D\u6216\u5BC6\u7801\u9519\u8BEF" }, 401);
  }
  const authUser = {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role === "admin" ? "admin" : "user"
  };
  let token;
  try {
    token = await signJwt(authUser, c.env.JWT_SECRET, "7d", {
      allowDevFallback: isLocalRequestUrl(c.req.url)
    });
  } catch {
    return c.json(
      { error: "SERVER_CONFIG_ERROR", message: "\u670D\u52A1\u7AEF\u672A\u6B63\u786E\u914D\u7F6E JWT_SECRET\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458" },
      500
    );
  }
  return c.json({
    token,
    user: authUser
  });
});
authRouter.get("/me", authMiddleware, async (c) => {
  const user = c.get("user");
  return c.json({ user });
});
authRouter.post("/change-password", authMiddleware, async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const { currentPassword, newPassword } = body;
  if (!currentPassword || !newPassword) {
    return c.json({ error: "BAD_REQUEST", message: "\u539F\u5BC6\u7801\u548C\u65B0\u5BC6\u7801\u4E0D\u80FD\u4E3A\u7A7A" }, 400);
  }
  if (newPassword.length < 6) {
    return c.json({ error: "BAD_REQUEST", message: "\u65B0\u5BC6\u7801\u957F\u5EA6\u81F3\u5C11\u9700\u8981 6 \u4E2A\u5B57\u7B26" }, 400);
  }
  const db = c.env.DB;
  const dbUser = await db.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first();
  if (!dbUser) {
    return c.json({ error: "USER_NOT_FOUND", message: "\u7528\u6237\u4E0D\u5B58\u5728" }, 404);
  }
  const isMatch = await verifyPassword(currentPassword, dbUser.password_hash);
  if (!isMatch) {
    return c.json({ error: "INVALID_CURRENT_PASSWORD", message: "\u539F\u5BC6\u7801\u9519\u8BEF" }, 400);
  }
  const newHash = await hashPassword(newPassword);
  const now = Date.now();
  await db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").bind(newHash, now, user.id).run();
  return c.json({ success: true, message: "\u5BC6\u7801\u4FEE\u6539\u6210\u529F" });
});

// shared/inflections.ts
function normalizeText(text) {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}
var INFLECTION_META = [
  { key: "plural", label: "\u590D\u6570" },
  { key: "thirdPerson", label: "\u7B2C\u4E09\u4EBA\u79F0\u5355\u6570" },
  { key: "presentParticiple", label: "\u73B0\u5728\u5206\u8BCD" },
  { key: "pastTense", label: "\u8FC7\u53BB\u5F0F" },
  { key: "pastParticiple", label: "\u8FC7\u53BB\u5206\u8BCD" },
  { key: "comparative", label: "\u6BD4\u8F83\u7EA7" },
  { key: "superlative", label: "\u6700\u9AD8\u7EA7" }
];
var INFLECTION_LABEL_MAP = Object.fromEntries(
  INFLECTION_META.map((m) => [m.key, m.label])
);
var VERB_POS_TOKENS = /* @__PURE__ */ new Set(["v", "vt", "vi", "verb", "aux", "aux.v", "v.aux", "modal"]);
var NOUN_POS_TOKENS = /* @__PURE__ */ new Set(["n", "noun", "cn", "un"]);
var ADJ_POS_TOKENS = /* @__PURE__ */ new Set(["adj", "a", "adjective"]);
var ADV_POS_TOKENS = /* @__PURE__ */ new Set(["adv", "ad", "adverb"]);
var PHRASE_POS_TOKENS = /* @__PURE__ */ new Set(["phr", "phrase", "idiom"]);
var OTHER_POS_TOKENS = /* @__PURE__ */ new Set([
  "prep",
  "conj",
  "pron",
  "int",
  "interj",
  "art",
  "num",
  "det",
  "abbr",
  "pref",
  "suf"
]);
var NON_VERB_PHRASE_PREFIXES = /* @__PURE__ */ new Set([
  "a",
  "an",
  "the",
  "in",
  "on",
  "at",
  "of",
  "by",
  "for",
  "to",
  "with",
  "from",
  "as",
  "into",
  "out",
  "off",
  "up",
  "down",
  "over",
  "under",
  "about",
  "after",
  "before",
  "between",
  "through",
  "without",
  "within",
  "more",
  "most",
  "very",
  "too",
  "so",
  "such",
  "no",
  "not",
  "all",
  "every",
  "each",
  "some",
  "any",
  "good",
  "bad",
  "high",
  "low",
  "new",
  "old",
  "big",
  "small",
  "long",
  "short",
  "first",
  "last",
  "next",
  "other",
  "same",
  "one",
  "two",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "his",
  "her",
  "its",
  "our",
  "their"
]);
var COMMON_VERB_PHRASE_LEADS = /* @__PURE__ */ new Set([
  "be",
  "have",
  "do",
  "go",
  "run",
  "give",
  "take",
  "write",
  "see",
  "eat",
  "make",
  "come",
  "get",
  "know",
  "think",
  "buy",
  "bring",
  "catch",
  "teach",
  "speak",
  "break",
  "choose",
  "keep",
  "leave",
  "feel",
  "find",
  "lose",
  "pay",
  "say",
  "sell",
  "send",
  "spend",
  "stand",
  "tell",
  "understand",
  "win",
  "put",
  "cut",
  "read",
  "hear",
  "meet",
  "sit",
  "sleep",
  "wear",
  "fly",
  "draw",
  "grow",
  "throw",
  "begin",
  "drink",
  "sing",
  "swim",
  "look",
  "turn",
  "set",
  "call",
  "carry",
  "check",
  "clean",
  "clear",
  "close",
  "count",
  "deal",
  "depend",
  "die",
  "dress",
  "drop",
  "end",
  "fall",
  "figure",
  "fill",
  "focus",
  "follow",
  "hand",
  "hang",
  "head",
  "help",
  "hold",
  "hurry",
  "join",
  "jump",
  "knock",
  "laugh",
  "lay",
  "lead",
  "let",
  "lie",
  "listen",
  "live",
  "lock",
  "log",
  "mix",
  "move",
  "open",
  "pass",
  "pick",
  "play",
  "point",
  "pull",
  "push",
  "reach",
  "refer",
  "relate",
  "rely",
  "reply",
  "respond",
  "result",
  "ring",
  "rise",
  "save",
  "search",
  "share",
  "show",
  "shut",
  "sign",
  "slow",
  "sort",
  "start",
  "stay",
  "step",
  "stick",
  "stop",
  "suffer",
  "switch",
  "talk",
  "tear",
  "try",
  "use",
  "wait",
  "wake",
  "walk",
  "wash",
  "watch",
  "wipe",
  "work",
  "worry",
  "agree",
  "adapt",
  "adjust",
  "apply",
  "belong",
  "care",
  "consist",
  "contribute",
  "devote",
  "insist",
  "lead",
  "object",
  "prefer",
  "prepare",
  "prevent",
  "protect",
  "provide",
  "remind"
]);
function extractPosFlags(meanings) {
  const flags = {
    hasVerb: false,
    hasNoun: false,
    hasUncountableOnly: false,
    hasAdj: false,
    hasAdv: false,
    hasPhrase: false,
    hasKnownPos: false
  };
  if (!Array.isArray(meanings) || meanings.length === 0) {
    return flags;
  }
  let hasCountableOrGenericNoun = false;
  let hasUncountableNoun = false;
  let hasOther = false;
  for (const m of meanings) {
    if (!m || typeof m.pos !== "string") continue;
    const zh = typeof m.zh === "string" ? m.zh : "";
    if (zh.includes("\u6682\u65E0\u4E2D\u6587") || zh.includes("\u8BF7\u624B\u52A8\u8F93\u5165") || zh.includes("\u8BF7\u7F16\u8F91")) {
      continue;
    }
    const tokens = m.pos.toLowerCase().split(/[/,&\s;；]+/).map((t) => t.replace(/\.+$/, "").trim()).filter(Boolean);
    for (const token of tokens) {
      if (VERB_POS_TOKENS.has(token)) {
        flags.hasVerb = true;
      } else if (NOUN_POS_TOKENS.has(token)) {
        flags.hasNoun = true;
        if (token === "un") {
          hasUncountableNoun = true;
        } else {
          hasCountableOrGenericNoun = true;
        }
      } else if (ADJ_POS_TOKENS.has(token)) {
        flags.hasAdj = true;
      } else if (ADV_POS_TOKENS.has(token)) {
        flags.hasAdv = true;
      } else if (PHRASE_POS_TOKENS.has(token)) {
        flags.hasPhrase = true;
      } else if (OTHER_POS_TOKENS.has(token)) {
        hasOther = true;
      }
    }
  }
  flags.hasUncountableOnly = hasUncountableNoun && !hasCountableOrGenericNoun;
  flags.hasKnownPos = flags.hasVerb || flags.hasNoun || flags.hasAdj || flags.hasAdv || flags.hasPhrase || hasOther;
  return flags;
}
function isVerbPhrase(phrase, meanings) {
  const norm = normalizeText(phrase);
  if (!norm.includes(" ")) return false;
  const firstWord = norm.split(/\s+/)[0];
  if (!firstWord || NON_VERB_PHRASE_PREFIXES.has(firstWord)) {
    return false;
  }
  const posFlags = extractPosFlags(meanings);
  if (posFlags.hasVerb) return true;
  return COMMON_VERB_PHRASE_LEADS.has(firstWord);
}
function cleanInflectionValue(raw2) {
  if (typeof raw2 !== "string") return void 0;
  const trimmed = raw2.trim().replace(/\s+/g, " ");
  if (!trimmed) return void 0;
  const lower = trimmed.toLowerCase();
  if (lower === "none" || lower === "n/a" || lower === "null" || lower === "-" || lower === "\u65E0") {
    return void 0;
  }
  if (!/[a-zA-Z]/.test(trimmed)) return void 0;
  return trimmed;
}
function filterInflectionsByPos(baseText, inflections, meanings) {
  if (!inflections) return {};
  const normBase = normalizeText(baseText);
  const isPhrase = normBase.includes(" ");
  const posFlags = extractPosFlags(meanings);
  const allowedKeys = /* @__PURE__ */ new Set();
  if (isPhrase) {
    if (isVerbPhrase(normBase, meanings)) {
      allowedKeys.add("thirdPerson");
      allowedKeys.add("presentParticiple");
      allowedKeys.add("pastTense");
      allowedKeys.add("pastParticiple");
    }
  } else if (posFlags.hasKnownPos) {
    if (posFlags.hasNoun && !posFlags.hasUncountableOnly) {
      allowedKeys.add("plural");
    }
    if (posFlags.hasVerb) {
      allowedKeys.add("thirdPerson");
      allowedKeys.add("presentParticiple");
      allowedKeys.add("pastTense");
      allowedKeys.add("pastParticiple");
    }
    if (posFlags.hasAdj || posFlags.hasAdv) {
      allowedKeys.add("comparative");
      allowedKeys.add("superlative");
    }
  } else {
    for (const { key } of INFLECTION_META) {
      allowedKeys.add(key);
    }
  }
  const filtered = {};
  for (const { key } of INFLECTION_META) {
    if (!allowedKeys.has(key)) continue;
    const cleaned = cleanInflectionValue(inflections[key]);
    if (cleaned) {
      filtered[key] = cleaned;
    }
  }
  return filtered;
}

// shared/etymology.ts
var PHRASE_FUNCTION_WORDS = /* @__PURE__ */ new Set([
  "be",
  "am",
  "is",
  "are",
  "was",
  "were",
  "been",
  "being",
  "do",
  "does",
  "did",
  "done",
  "have",
  "has",
  "had",
  "get",
  "got",
  "take",
  "took",
  "make",
  "made",
  "a",
  "an",
  "the",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "from",
  "by",
  "as",
  "into",
  "up",
  "out",
  "off",
  "down",
  "over",
  "about",
  "it",
  "one",
  "ones",
  "oneself",
  "not",
  "no",
  "so",
  "than"
]);
var PREFIX_RULES = [
  { forms: ["inter"], label: "inter-", meaning: "\u5728\u2026\u2026\u4E4B\u95F4\u3001\u76F8\u4E92" },
  { forms: ["trans"], label: "trans-", meaning: "\u8DE8\u8D8A\u3001\u8F6C\u6362\u3001\u8F6C\u79FB" },
  { forms: ["super"], label: "super-", meaning: "\u8D85\u7EA7\u3001\u5728\u2026\u2026\u4E4B\u4E0A" },
  { forms: ["micro"], label: "micro-", meaning: "\u5FAE\u3001\u5FAE\u5C0F" },
  { forms: ["multi"], label: "multi-", meaning: "\u591A\u3001\u591A\u79CD" },
  { forms: ["under"], label: "under-", meaning: "\u5728\u2026\u2026\u4E0B\u3001\u4E0D\u8DB3" },
  { forms: ["anti"], label: "anti-", meaning: "\u53CD\u5BF9\u3001\u6297\u3001\u9632" },
  { forms: ["auto"], label: "auto-", meaning: "\u81EA\u5DF1\u3001\u81EA\u52A8" },
  { forms: ["over"], label: "over-", meaning: "\u8FC7\u5EA6\u3001\u5728\u2026\u2026\u4E0A\u65B9" },
  { forms: ["fore"], label: "fore-", meaning: "\u5728\u524D\u9762\u3001\u9884\u5148" },
  { forms: ["tele"], label: "tele-", meaning: "\u8FDC\u8DDD\u79BB\u3001\u7535\u4FE1" },
  { forms: ["pre"], label: "pre-", meaning: "\u9884\u5148\u3001\u5728\u2026\u2026\u4E4B\u524D" },
  { forms: ["pro"], label: "pro-", meaning: "\u5411\u524D\u3001\u652F\u6301" },
  { forms: ["dis"], label: "dis-", meaning: "\u5426\u5B9A\u3001\u5206\u79BB\u3001\u53BB\u9664" },
  { forms: ["mis"], label: "mis-", meaning: "\u9519\u8BEF\u3001\u4E0D\u826F" },
  { forms: ["sub"], label: "sub-", meaning: "\u5728\u4E0B\u9762\u3001\u6B21\u7EA7" },
  { forms: ["com", "con", "col", "co"], label: "co-/com-/con-/col-", meaning: "\u5171\u540C\u3001\u5168\u90E8\u3001\u52A0\u5F3A" },
  { forms: ["out"], label: "out-", meaning: "\u5411\u5916\u3001\u8D85\u8FC7" },
  { forms: ["un"], label: "un-", meaning: "\u4E0D\u3001\u5426\u5B9A\u3001\u76F8\u53CD\u52A8\u4F5C" },
  { forms: ["in", "im", "il", "ir"], label: "in-/im-/il-/ir-", meaning: "\u5411\u5185\uFF1B\u6216\u8868\u793A\u5426\u5B9A\u201C\u4E0D\u3001\u65E0\u201D" },
  { forms: ["re"], label: "re-", meaning: "\u56DE\u3001\u91CD\u65B0\u3001\u518D\u6B21\u3001\u76F8\u4E92" },
  { forms: ["ex"], label: "ex-", meaning: "\u5411\u5916\u3001\u8D85\u51FA" },
  { forms: ["de"], label: "de-", meaning: "\u5411\u4E0B\u3001\u53BB\u9664\u3001\u4F7F\u51CF\u5F31" },
  { forms: ["en", "em"], label: "en-/em-", meaning: "\u4F7F\u6210\u4E3A\u3001\u7F6E\u4E8E\u2026\u2026\u4E4B\u4E2D" },
  { forms: ["bi"], label: "bi-", meaning: "\u4E8C\u3001\u53CC" }
];
var ROOT_RULES = [
  { forms: ["struct"], label: "struct", meaning: "\u5EFA\u9020\u3001\u6784\u5EFA" },
  { forms: ["scrib", "script"], label: "scrib/script", meaning: "\u5199\u3001\u8BB0\u5F55" },
  { forms: ["spect", "spic", "spec"], label: "spect/spic/spec", meaning: "\u770B\u3001\u89C2\u5BDF" },
  { forms: ["chron"], label: "chron", meaning: "\u65F6\u95F4" },
  { forms: ["graph", "gram"], label: "graph/gram", meaning: "\u5199\u3001\u753B\u3001\u6587\u5B57" },
  { forms: ["gress", "grad"], label: "grad/gress", meaning: "\u6B65\u3001\u884C\u3001\u524D\u8FDB" },
  { forms: ["press"], label: "press", meaning: "\u538B\u3001\u6309" },
  { forms: ["tract"], label: "tract", meaning: "\u62C9\u3001\u62D6\u3001\u5F15" },
  { forms: ["simil"], label: "simil", meaning: "\u76F8\u4F3C\u3001\u76F8\u540C" },
  { forms: ["popul"], label: "popul", meaning: "\u4EBA\u6C11\u3001\u5927\u4F17" },
  { forms: ["dict", "dic"], label: "dict/dic", meaning: "\u8BF4\u3001\u8A00\u3001\u5BA3\u544A" },
  { forms: ["port"], label: "port", meaning: "\u642C\u8FD0\u3001\u6E2F\u53E3" },
  { forms: ["form"], label: "form", meaning: "\u5F62\u5F0F\u3001\u5F62\u6210\u3001\u5851\u9020" },
  { forms: ["duct", "duc"], label: "duc/duct", meaning: "\u5F15\u5BFC\u3001\u5E26\u6765" },
  { forms: ["miss", "mit"], label: "mit/miss", meaning: "\u9001\u3001\u6295\u3001\u6D3E" },
  { forms: ["pend", "pens"], label: "pend/pens", meaning: "\u60AC\u6302\u3001\u79F0\u91CD\u3001\u82B1\u8D39" },
  { forms: ["tain", "ten", "tin"], label: "tain/ten/tin", meaning: "\u63E1\u3001\u6301\u3001\u4FDD\u6301" },
  { forms: ["vers", "vert"], label: "vers/vert", meaning: "\u8F6C\u3001\u8F6C\u53D8" },
  { forms: ["logue", "log"], label: "log/logue", meaning: "\u8BF4\u8BDD\u3001\u7814\u7A76\u3001\u903B\u8F91" },
  { forms: ["phon"], label: "phon", meaning: "\u58F0\u97F3\u3001\u53D1\u97F3" },
  { forms: ["path"], label: "path", meaning: "\u611F\u53D7\u3001\u82E6\u75DB\u3001\u901A\u9053" },
  { forms: ["sens", "sent"], label: "sens/sent", meaning: "\u611F\u89C9\u3001\u601D\u60F3" },
  { forms: ["cogn"], label: "cogn", meaning: "\u77E5\u9053\u3001\u8BA4\u8BC6" },
  { forms: ["puls", "pel"], label: "pel/puls", meaning: "\u63A8\u3001\u9A71\u52A8" },
  { forms: ["rupt"], label: "rupt", meaning: "\u7834\u3001\u65AD" },
  { forms: ["sign"], label: "sign", meaning: "\u8BB0\u53F7\u3001\u6807\u5FD7" },
  { forms: ["serv"], label: "serv", meaning: "\u670D\u52A1\u3001\u4FDD\u7559\u3001\u89C2\u5BDF" },
  { forms: ["stat", "sist", "sta"], label: "sist/sta/stat", meaning: "\u7AD9\u7ACB\u3001\u653E\u7F6E\u3001\u6301\u4E45" },
  { forms: ["spir"], label: "spir", meaning: "\u547C\u5438\u3001\u7CBE\u795E" },
  { forms: ["tend", "tens", "tent"], label: "tend/tens/tent", meaning: "\u4F38\u3001\u8D8B\u5411" },
  { forms: ["vent", "ven"], label: "ven/vent", meaning: "\u6765\u3001\u5230\u8FBE" },
  { forms: ["ceed", "cess", "ced"], label: "ced/ceed/cess", meaning: "\u8D70\u3001\u9000\u3001\u524D\u8FDB" },
  { forms: ["clud", "clus"], label: "clud/clus", meaning: "\u5173\u95ED" },
  { forms: ["corp"], label: "corp", meaning: "\u8EAB\u4F53\u3001\u56E2\u4F53" },
  { forms: ["cred"], label: "cred", meaning: "\u76F8\u4FE1\u3001\u4FE1\u4EFB" },
  { forms: ["fact", "fect", "fac"], label: "fac/fact/fect", meaning: "\u505A\u3001\u5236\u4F5C" },
  { forms: ["lect", "leg"], label: "lect/leg", meaning: "\u9009\u62E9\u3001\u6536\u96C6\u3001\u8BFB" },
  { forms: ["ceiv", "cept", "cap"], label: "ceiv/cept/cap", meaning: "\u62FF\u3001\u6293\u3001\u53D6\u5F97" },
  { forms: ["soci"], label: "soci", meaning: "\u540C\u4F34\u3001\u8054\u5408\u3001\u793E\u4F1A" },
  { forms: ["solv", "solut"], label: "solv/solut", meaning: "\u677E\u5F00\u3001\u89E3\u51B3" },
  { forms: ["temp"], label: "temp", meaning: "\u65F6\u95F4\u3001\u8C03\u8282" },
  { forms: ["term"], label: "term", meaning: "\u754C\u9650\u3001\u672F\u8BED\u3001\u671F" },
  { forms: ["test"], label: "test", meaning: "\u6D4B\u8BD5\u3001\u8BC1\u660E" },
  { forms: ["tort"], label: "tort", meaning: "\u626D\u66F2\u3001\u5F2F\u66F2" },
  { forms: ["medi"], label: "medi", meaning: "\u4E2D\u95F4\u3001\u5A92\u4ECB" },
  { forms: ["norm"], label: "norm", meaning: "\u6807\u51C6\u3001\u89C4\u8303" },
  { forms: ["part"], label: "part", meaning: "\u90E8\u5206\u3001\u5206\u5F00" },
  { forms: ["prim"], label: "prim", meaning: "\u7B2C\u4E00\u3001\u9996\u8981" },
  { forms: ["rect"], label: "rect", meaning: "\u76F4\u3001\u6B63\u3001\u6307\u5BFC" },
  { forms: ["sequ", "sec"], label: "sec/sequ", meaning: "\u8DDF\u968F" },
  { forms: ["volv", "volut"], label: "volv/volut", meaning: "\u5377\u3001\u8F6C" },
  { forms: ["vid", "vis"], label: "vis/vid", meaning: "\u770B\u3001\u53EF\u89C1" },
  { forms: ["pos", "pon"], label: "pos/pon", meaning: "\u653E\u3001\u653E\u7F6E" },
  { forms: ["ject"], label: "ject", meaning: "\u6295\u3001\u63B7\u3001\u6254" },
  { forms: ["voc", "vok"], label: "voc/vok", meaning: "\u58F0\u97F3\u3001\u558A\u53EB" },
  { forms: ["mob", "mot", "mov"], label: "mob/mot/mov", meaning: "\u79FB\u52A8\u3001\u52A8" },
  { forms: ["lat"], label: "lat", meaning: "\u5E26\u3001\u5E26\u6765\u3001\u653E" },
  { forms: ["fer"], label: "fer", meaning: "\u5E26\u3001\u62FF\u3001\u4EA7\u751F" },
  { forms: ["mem"], label: "mem", meaning: "\u8BB0\u5FC6" },
  { forms: ["val"], label: "val", meaning: "\u4EF7\u503C\u3001\u5F3A\u58EE" },
  { forms: ["aud"], label: "aud", meaning: "\u542C" },
  { forms: ["bio"], label: "bio", meaning: "\u751F\u547D\u3001\u751F\u7269" },
  { forms: ["cur"], label: "cur", meaning: "\u8DD1\u3001\u53D1\u751F\u3001\u5173\u5FC3" },
  { forms: ["fin"], label: "fin", meaning: "\u754C\u9650\u3001\u7ED3\u675F" },
  { forms: ["flu"], label: "flu", meaning: "\u6D41\u3001\u6D41\u52A8" },
  { forms: ["gen"], label: "gen", meaning: "\u4EA7\u751F\u3001\u8D77\u6E90\u3001\u79CD\u7C7B" },
  { forms: ["loc"], label: "loc", meaning: "\u5730\u65B9\u3001\u4F4D\u7F6E" },
  { forms: ["man"], label: "man", meaning: "\u624B\u3001\u4EBA\u5DE5" },
  { forms: ["min"], label: "min", meaning: "\u5C0F\u3001\u5C11\u3001\u7A81\u51FA" },
  { forms: ["nat"], label: "nat", meaning: "\u51FA\u751F\u3001\u672C\u8D28" },
  { forms: ["nov"], label: "nov", meaning: "\u65B0" },
  { forms: ["ord"], label: "ord", meaning: "\u987A\u5E8F\u3001\u547D\u4EE4" },
  { forms: ["ped"], label: "ped", meaning: "\u811A\u3001\u8D70" },
  { forms: ["plic", "pli"], label: "pli/plic", meaning: "\u6298\u53E0\u3001\u500D" },
  { forms: ["sci"], label: "sci", meaning: "\u77E5\u9053\u3001\u77E5\u8BC6" },
  { forms: ["urb"], label: "urb", meaning: "\u57CE\u5E02" },
  { forms: ["vac"], label: "vac", meaning: "\u7A7A\u3001\u7A7A\u95F2" },
  { forms: ["viv", "vit"], label: "viv/vit", meaning: "\u6D3B\u3001\u751F\u547D" },
  { forms: ["act", "ag"], label: "act/ag", meaning: "\u505A\u3001\u884C\u52A8" }
];
var SUFFIX_RULES = [
  { forms: ["ation", "ition", "tion", "sion"], label: "-ation/-tion/-sion", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u52A8\u4F5C\u3001\u72B6\u6001\u6216\u7ED3\u679C" },
  { forms: ["ative", "ive"], label: "-ive/-ative", meaning: "\u5F62\u5BB9\u8BCD/\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u6709\u2026\u2026\u503E\u5411\u7684\u201D" },
  { forms: ["wards", "ward"], label: "-ward/-wards", meaning: "\u526F\u8BCD/\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u5411\u2026\u2026\u65B9\u5411\u201D" },
  { forms: ["able", "ible"], label: "-able/-ible", meaning: "\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u53EF\u2026\u2026\u7684\u3001\u80FD\u2026\u2026\u7684\u201D" },
  { forms: ["ment"], label: "-ment", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u884C\u4E3A\u3001\u8FC7\u7A0B\u6216\u4EA7\u7269" },
  { forms: ["ness"], label: "-ness", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u6027\u8D28\u6216\u72B6\u6001" },
  { forms: ["ship"], label: "-ship", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u5173\u7CFB\u3001\u8EAB\u4EFD\u6216\u6280\u80FD" },
  { forms: ["hood"], label: "-hood", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u65F6\u671F\u3001\u72B6\u6001\u6216\u7FA4\u4F53" },
  { forms: ["less"], label: "-less", meaning: "\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u65E0\u3001\u6CA1\u6709\u201D" },
  { forms: ["ious", "ous"], label: "-ous/-ious", meaning: "\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u5145\u6EE1\u2026\u2026\u7684\u3001\u5177\u6709\u2026\u2026\u6027\u8D28\u7684\u201D" },
  { forms: ["ial", "al"], label: "-al/-ial", meaning: "\u5F62\u5BB9\u8BCD/\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u2026\u2026\u7684\uFF1B\u6216\u8FC7\u7A0B/\u884C\u4E3A\u201D" },
  { forms: ["ity", "ty"], label: "-ity/-ty", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u62BD\u8C61\u6027\u8D28\u6216\u72B6\u6001" },
  { forms: ["ful"], label: "-ful", meaning: "\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u5145\u6EE1\u2026\u2026\u7684\u201D" },
  { forms: ["ize", "ise"], label: "-ize/-ise", meaning: "\u52A8\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u4F7F\u2026\u2026\u5316\u3001\u5B9E\u884C\u201D" },
  { forms: ["ist"], label: "-ist", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u2026\u2026\u5BB6\u3001\u4E3B\u4E49\u8005\u201D" },
  { forms: ["ism"], label: "-ism", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u4E3B\u4E49\u3001\u5B66\u8BF4\u3001\u73B0\u8C61\u201D" },
  { forms: ["dom"], label: "-dom", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u9886\u57DF\u3001\u5730\u4F4D\u3001\u72B6\u6001\u201D" },
  { forms: ["ing"], label: "-ing", meaning: "\u73B0\u5728\u5206\u8BCD/\u52A8\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u6B63\u5728\u8FDB\u884C\u6216\u4E8B\u7269" },
  { forms: ["er", "or"], label: "-er/-or", meaning: "\u540D\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u505A\u2026\u2026\u7684\u4EBA\u6216\u7269\u201D" },
  { forms: ["en"], label: "-en", meaning: "\u52A8\u8BCD/\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u4F7F\u6210\u4E3A\uFF1B\u7531\u2026\u2026\u5236\u6210\u7684\u201D" },
  { forms: ["ed"], label: "-ed", meaning: "\u8FC7\u53BB\u5F0F/\u8FC7\u53BB\u5206\u8BCD\u6216\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u201C\u5DF2\u2026\u2026\u7684\u3001\u88AB\u2026\u2026\u7684\u201D" },
  { forms: ["ly"], label: "-ly", meaning: "\u526F\u8BCD\u6216\u5F62\u5BB9\u8BCD\u540E\u7F00\uFF0C\u8868\u65B9\u5F0F\u6216\u201C\u5177\u6709\u2026\u2026\u7279\u5F81\u7684\u201D" }
];
function extractCoreWordFromPhrase(phrase) {
  const words = normalizeText(phrase).split(/\s+/).map((w) => w.replace(/[^a-z-]/g, "")).filter(Boolean);
  if (words.length === 0) return null;
  const contentWords = words.filter((w) => !PHRASE_FUNCTION_WORDS.has(w) && w.length >= 3);
  const pool = contentWords.length > 0 ? contentWords : words;
  let best = pool[0];
  for (const w of pool) {
    if (w.length > best.length) {
      best = w;
    }
  }
  return best || null;
}
function stripHtmlAndWhitespace(raw2) {
  return raw2.replace(/<[^>]+>/g, "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
}
function formatYoudaoEtymology(rawValue, rels, coreWordLabel) {
  const parts = [];
  if (rawValue && typeof rawValue === "string") {
    const cleaned = stripHtmlAndWhitespace(rawValue).replace(/\n+/g, " ").trim();
    if (/[\u4e00-\u9fa5]/.test(cleaned)) {
      const sentences = cleaned.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean);
      let summary = "";
      for (const s of sentences) {
        if (!summary) {
          summary = s.length > 220 ? `${s.slice(0, 217)}...` : s;
        } else if (summary.length + s.length <= 220) {
          summary += s;
        } else {
          break;
        }
        if (sentences.indexOf(s) >= 1) break;
      }
      if (summary) {
        parts.push(coreWordLabel ? `\u3010\u77ED\u8BED\u6838\u5FC3\u8BCD ${coreWordLabel}\u3011${summary}` : summary);
      }
    }
  }
  if (Array.isArray(rels) && rels.length > 0) {
    const cognateList = [];
    for (const group of rels) {
      const relWords = group?.rel?.words;
      if (!Array.isArray(relWords)) continue;
      for (const rw of relWords) {
        if (typeof rw?.word === "string" && typeof rw?.tran === "string") {
          const word = rw.word.trim();
          const tran = rw.tran.trim().replace(/[；;]+$/, "");
          if (word && /[\u4e00-\u9fa5]/.test(tran)) {
            const briefTran = tran.split(/[；;，,]/)[0].trim();
            cognateList.push(`${word}\uFF08${briefTran}\uFF09`);
          }
        }
        if (cognateList.length >= 3) break;
      }
      if (cognateList.length >= 3) break;
    }
    if (cognateList.length > 0) {
      parts.push(`\u540C\u6839\u62D3\u5C55\uFF1A${cognateList.join("\u3001")}`);
    }
  }
  return parts.join("\n").trim();
}
function analyzeSingleWordParts(word) {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return { matchedParts: [] };
  let remaining = clean;
  let prefixRule;
  let matchedPrefixForm = "";
  let suffixRule;
  let matchedSuffixForm = "";
  for (const rule of PREFIX_RULES) {
    for (const form of rule.forms) {
      if (remaining.startsWith(form) && remaining.length - form.length >= 3) {
        prefixRule = rule;
        matchedPrefixForm = form;
        remaining = remaining.slice(form.length);
        break;
      }
    }
    if (prefixRule) break;
  }
  for (const rule of SUFFIX_RULES) {
    for (const form of rule.forms) {
      if (remaining.endsWith(form) && remaining.length - form.length >= 2) {
        suffixRule = rule;
        matchedSuffixForm = form;
        remaining = remaining.slice(0, -form.length);
        break;
      }
    }
    if (suffixRule) break;
  }
  let rootRule;
  for (const rule of ROOT_RULES) {
    if (rule.forms.some(
      (form) => remaining.includes(form) || remaining.length >= 3 && clean.includes(form) && matchedPrefixForm !== form
    )) {
      rootRule = rule;
      break;
    }
  }
  const matchedParts = [];
  if (prefixRule) {
    matchedParts.push(`${matchedPrefixForm}-\uFF08\u524D\u7F00\uFF1A${prefixRule.meaning}\uFF09`);
  }
  if (rootRule) {
    matchedParts.push(`${rootRule.label}\uFF08\u8BCD\u6839\uFF1A${rootRule.meaning}\uFF09`);
  }
  if (suffixRule) {
    matchedParts.push(`-${matchedSuffixForm}\uFF08${suffixRule.meaning}\uFF09`);
  }
  return {
    matchedParts,
    prefix: prefixRule ? `${matchedPrefixForm}-` : void 0,
    root: rootRule?.label,
    suffix: suffixRule ? `-${matchedSuffixForm}` : void 0
  };
}
function analyzeWordMorphology(rawText) {
  const norm = normalizeText(rawText);
  if (!norm) {
    return "\u57FA\u7840\u8BCD\u6761\uFF1A\u8BF7\u7ED3\u5408\u97F3\u8282\u3001\u8BCD\u4E49\u4E0E\u4F8B\u53E5\u8BED\u5883\u8BB0\u5FC6\u3002";
  }
  if (norm.includes(" ")) {
    const tokens = norm.split(/\s+/).filter(Boolean);
    const coreWord = extractCoreWordFromPhrase(norm);
    const joinedFormula = tokens.join(" + ");
    if (coreWord) {
      const coreAnalysis = analyzeSingleWordParts(coreWord);
      if (coreAnalysis.matchedParts.length > 0) {
        return `\u77ED\u8BED\u6784\u8BCD\u62C6\u89E3\uFF1A\u7531 "${joinedFormula}" \u7EC4\u6210\uFF1B\u6838\u5FC3\u8BCD ${coreWord} \u2192 ${coreAnalysis.matchedParts.join(" + ")}\u3002`;
      }
      return `\u77ED\u8BED\u7ED3\u6784\u89E3\u6790\uFF1A\u7531 "${joinedFormula}" \u6784\u6210\u56FA\u5B9A\u642D\u914D\uFF0C\u5EFA\u8BAE\u4EE5\u6838\u5FC3\u8BCD "${coreWord}" \u4E3A\u4E2D\u5FC3\u7ED3\u5408\u4ECB\u8BCD/\u526F\u8BCD\u642D\u914D\u8BB0\u5FC6\u3002`;
    }
    return `\u77ED\u8BED\u7ED3\u6784\u89E3\u6790\uFF1A\u7531 "${joinedFormula}" \u6784\u6210\u7684\u56FA\u5B9A\u8868\u8FBE\uFF0C\u5EFA\u8BAE\u6574\u4F53\u628A\u63E1\u8BED\u5883\u4E0E\u642D\u914D\u7528\u6CD5\u3002`;
  }
  const single = analyzeSingleWordParts(norm);
  if (single.matchedParts.length > 0) {
    return `\u6784\u8BCD\u62C6\u89E3\uFF1A${single.matchedParts.join(" + ")} \u2192 \u53EF\u6309\u8BCD\u6839\u8BCD\u7F00\u903B\u8F91\u8F85\u52A9\u7406\u89E3\u8BCD\u4E49\u4E0E\u62FC\u5199\u3002`;
  }
  return "\u57FA\u7840\u6838\u5FC3\u8BCD\u6839\u8BCD\uFF1A\u5EFA\u8BAE\u7ED3\u5408\u97F3\u8282\u62FC\u8BFB\u4E0E\u8BED\u5883\u4F8B\u53E5\u6574\u4F53\u8BB0\u5FC6\uFF0C\u5E76\u7559\u610F\u5176\u5E38\u89C1\u8BCD\u5F62\u53D8\u5316\u4E0E\u6D3E\u751F\u7528\u6CD5\u3002";
}

// functions/api/services/enricher.ts
var IRREGULAR_VERBS = {
  be: { thirdPerson: "is", presentParticiple: "being", pastTense: "was", pastParticiple: "been" },
  have: { thirdPerson: "has", presentParticiple: "having", pastTense: "had", pastParticiple: "had" },
  do: { thirdPerson: "does", presentParticiple: "doing", pastTense: "did", pastParticiple: "done" },
  go: { thirdPerson: "goes", presentParticiple: "going", pastTense: "went", pastParticiple: "gone" },
  run: { plural: "runs", thirdPerson: "runs", presentParticiple: "running", pastTense: "ran", pastParticiple: "run" },
  give: { thirdPerson: "gives", presentParticiple: "giving", pastTense: "gave", pastParticiple: "given" },
  take: { thirdPerson: "takes", presentParticiple: "taking", pastTense: "took", pastParticiple: "taken" },
  write: { thirdPerson: "writes", presentParticiple: "writing", pastTense: "wrote", pastParticiple: "written" },
  see: { thirdPerson: "sees", presentParticiple: "seeing", pastTense: "saw", pastParticiple: "seen" },
  eat: { thirdPerson: "eats", presentParticiple: "eating", pastTense: "ate", pastParticiple: "eaten" },
  make: { thirdPerson: "makes", presentParticiple: "making", pastTense: "made", pastParticiple: "made" },
  come: { thirdPerson: "comes", presentParticiple: "coming", pastTense: "came", pastParticiple: "come" },
  get: { thirdPerson: "gets", presentParticiple: "getting", pastTense: "got", pastParticiple: "gotten" },
  know: { thirdPerson: "knows", presentParticiple: "knowing", pastTense: "knew", pastParticiple: "known" },
  think: { thirdPerson: "thinks", presentParticiple: "thinking", pastTense: "thought", pastParticiple: "thought" },
  buy: { thirdPerson: "buys", presentParticiple: "buying", pastTense: "bought", pastParticiple: "bought" },
  bring: { thirdPerson: "brings", presentParticiple: "bringing", pastTense: "brought", pastParticiple: "brought" },
  catch: { thirdPerson: "catches", presentParticiple: "catching", pastTense: "caught", pastParticiple: "caught" },
  teach: { thirdPerson: "teaches", presentParticiple: "teaching", pastTense: "taught", pastParticiple: "taught" },
  speak: { thirdPerson: "speaks", presentParticiple: "speaking", pastTense: "spoke", pastParticiple: "spoken" },
  break: { plural: "breaks", thirdPerson: "breaks", presentParticiple: "breaking", pastTense: "broke", pastParticiple: "broken" },
  choose: { thirdPerson: "chooses", presentParticiple: "choosing", pastTense: "chose", pastParticiple: "chosen" },
  keep: { thirdPerson: "keeps", presentParticiple: "keeping", pastTense: "kept", pastParticiple: "kept" },
  leave: { thirdPerson: "leaves", presentParticiple: "leaving", pastTense: "left", pastParticiple: "left" },
  feel: { thirdPerson: "feels", presentParticiple: "feeling", pastTense: "felt", pastParticiple: "felt" },
  find: { thirdPerson: "finds", presentParticiple: "finding", pastTense: "found", pastParticiple: "found" },
  lose: { thirdPerson: "loses", presentParticiple: "losing", pastTense: "lost", pastParticiple: "lost" },
  pay: { thirdPerson: "pays", presentParticiple: "paying", pastTense: "paid", pastParticiple: "paid" },
  say: { thirdPerson: "says", presentParticiple: "saying", pastTense: "said", pastParticiple: "said" },
  sell: { thirdPerson: "sells", presentParticiple: "selling", pastTense: "sold", pastParticiple: "sold" },
  send: { thirdPerson: "sends", presentParticiple: "sending", pastTense: "sent", pastParticiple: "sent" },
  spend: { thirdPerson: "spends", presentParticiple: "spending", pastTense: "spent", pastParticiple: "spent" },
  stand: { plural: "stands", thirdPerson: "stands", presentParticiple: "standing", pastTense: "stood", pastParticiple: "stood" },
  tell: { thirdPerson: "tells", presentParticiple: "telling", pastTense: "told", pastParticiple: "told" },
  understand: { thirdPerson: "understands", presentParticiple: "understanding", pastTense: "understood", pastParticiple: "understood" },
  win: { plural: "wins", thirdPerson: "wins", presentParticiple: "winning", pastTense: "won", pastParticiple: "won" },
  put: { thirdPerson: "puts", presentParticiple: "putting", pastTense: "put", pastParticiple: "put" },
  cut: { plural: "cuts", thirdPerson: "cuts", presentParticiple: "cutting", pastTense: "cut", pastParticiple: "cut" },
  read: { thirdPerson: "reads", presentParticiple: "reading", pastTense: "read", pastParticiple: "read" },
  hear: { thirdPerson: "hears", presentParticiple: "hearing", pastTense: "heard", pastParticiple: "heard" },
  meet: { thirdPerson: "meets", presentParticiple: "meeting", pastTense: "met", pastParticiple: "met" },
  sit: { thirdPerson: "sits", presentParticiple: "sitting", pastTense: "sat", pastParticiple: "sat" },
  sleep: { thirdPerson: "sleeps", presentParticiple: "sleeping", pastTense: "slept", pastParticiple: "slept" },
  wear: { thirdPerson: "wears", presentParticiple: "wearing", pastTense: "wore", pastParticiple: "worn" },
  fly: { plural: "flies", thirdPerson: "flies", presentParticiple: "flying", pastTense: "flew", pastParticiple: "flown" },
  draw: { thirdPerson: "draws", presentParticiple: "drawing", pastTense: "drew", pastParticiple: "drawn" },
  grow: { thirdPerson: "grows", presentParticiple: "growing", pastTense: "grew", pastParticiple: "grown" },
  throw: { thirdPerson: "throws", presentParticiple: "throwing", pastTense: "threw", pastParticiple: "thrown" },
  begin: { thirdPerson: "begins", presentParticiple: "beginning", pastTense: "began", pastParticiple: "begun" },
  drink: { plural: "drinks", thirdPerson: "drinks", presentParticiple: "drinking", pastTense: "drank", pastParticiple: "drunk" },
  sing: { thirdPerson: "sings", presentParticiple: "singing", pastTense: "sang", pastParticiple: "sung" },
  swim: { thirdPerson: "swims", presentParticiple: "swimming", pastTense: "swam", pastParticiple: "swum" }
};
var COMMON_HOMOPHONE_MAP = {
  right: ["write", "rite"],
  write: ["right", "rite"],
  meat: ["meet"],
  meet: ["meat"],
  sea: ["see"],
  see: ["sea"],
  sun: ["son"],
  son: ["sun"],
  hear: ["here"],
  here: ["hear"],
  buy: ["by", "bye"],
  by: ["buy", "bye"],
  hour: ["our"],
  our: ["hour"],
  flower: ["flour"],
  flour: ["flower"],
  piece: ["peace"],
  peace: ["piece"],
  wait: ["weight"],
  weight: ["wait"],
  tail: ["tale"],
  tale: ["tail"],
  road: ["rode", "rowed"],
  rode: ["road"],
  pair: ["pear"],
  pear: ["pair"],
  stare: ["stair"],
  stair: ["stare"]
};
function hasChinese(str) {
  if (!str) return false;
  return /[\u4e00-\u9fa5]/.test(str);
}
function isPlaceholderMeaning(zh) {
  if (!zh || !hasChinese(zh)) return true;
  if (zh.includes("\u8BF7\u7F16\u8F91") || zh.includes("\u6682\u65E0\u4E2D\u6587")) return true;
  return false;
}
function isPlaceholderExample(zh) {
  if (!zh || !hasChinese(zh)) return true;
  if (zh.includes("\u8BF7\u9605\u8BFB\u7406\u89E3") || /^这是关于\s*.+\s*的例句[。.]?$/.test(zh.trim())) return true;
  return false;
}
function parseMeaningString(rawStr, isPhrase) {
  const raw2 = rawStr.trim();
  if (!raw2 || !hasChinese(raw2)) return null;
  const posMatch = raw2.match(/^([a-zA-Z]+\.?)\s*(.+)$/);
  if (posMatch) {
    const pos = posMatch[1].endsWith(".") ? posMatch[1] : `${posMatch[1]}.`;
    let zh = posMatch[2].trim();
    if (zh.includes("\uFF1A") || zh.includes(":")) {
      const parts = zh.split(/[:：]/);
      if (hasChinese(parts[0])) {
        zh = parts[0].trim();
      }
    }
    zh = zh.replace(/[…\.\s]+$/, "").trim();
    if (!zh || isPlaceholderMeaning(zh)) return null;
    return { pos, zh };
  }
  if (raw2.includes("\uFF1A") || raw2.includes(":")) {
    const parts = raw2.split(/[:：]/);
    if (hasChinese(parts[0])) {
      const zh = parts[0].replace(/[…\.\s]+$/, "").trim();
      if (zh && !isPlaceholderMeaning(zh)) {
        return {
          pos: isPhrase ? "phr." : "n./v.",
          zh
        };
      }
    }
  }
  const cleanZh = raw2.replace(/[…\.\s]+$/, "").trim();
  if (!cleanZh || isPlaceholderMeaning(cleanZh)) return null;
  return {
    pos: isPhrase ? "phr." : "n./v.",
    zh: cleanZh
  };
}
function heuristicSyllableSplit(word) {
  if (word.includes(" ") || word.includes("-") || word.length <= 4) {
    return word;
  }
  return word.replace(/(in)(for)(ma)(tion)/gi, "$1\xB7$2\xB7$3\xB7$4").replace(/(com)(pu)(ter)/gi, "$1\xB7$2\xB7$3").replace(/(beau)(ti)(ful)/gi, "$1\xB7$2\xB7$3").replace(/([^aeiouy]{1,2})([aeiouy]+)([^aeiouy]+)([aeiouy]+)/gi, (match2, p1, p2, p3, p4) => {
    if (p3.length >= 2) {
      return `${p1}${p2}${p3.slice(0, 1)}\xB7${p3.slice(1)}${p4}`;
    }
    return `${p1}${p2}\xB7${p3}${p4}`;
  });
}
var IRREGULAR_PLURALS = {
  child: "children",
  man: "men",
  woman: "women",
  person: "people",
  foot: "feet",
  tooth: "teeth",
  mouse: "mice",
  goose: "geese",
  ox: "oxen",
  leaf: "leaves",
  knife: "knives",
  life: "lives",
  wife: "wives",
  wolf: "wolves",
  shelf: "shelves",
  half: "halves",
  calf: "calves",
  loaf: "loaves",
  thief: "thieves",
  tomato: "tomatoes",
  potato: "potatoes",
  hero: "heroes",
  deer: "deer",
  sheep: "sheep",
  fish: "fish",
  analysis: "analyses",
  basis: "bases",
  crisis: "crises",
  phenomenon: "phenomena",
  criterion: "criteria"
};
var UNCOUNTABLE_NOUNS = /* @__PURE__ */ new Set([
  "information",
  "advice",
  "news",
  "furniture",
  "equipment",
  "knowledge",
  "weather",
  "homework",
  "housework",
  "luggage",
  "baggage",
  "music",
  "water",
  "milk",
  "money",
  "bread",
  "rice",
  "sugar",
  "salt",
  "air",
  "traffic",
  "software",
  "hardware",
  "evidence",
  "research",
  "progress",
  "health",
  "wealth",
  "fun",
  "luck",
  "humour",
  "humor",
  "happiness",
  "sadness",
  "patience",
  "courage",
  "energy",
  "electricity",
  "pollution",
  "garbage",
  "rubbish",
  "trash",
  "clothing",
  "jewelry",
  "machinery",
  "scenery",
  "poetry",
  "vocabulary",
  "fun",
  "work"
]);
var IRREGULAR_ADJ_ADV = {
  good: { comparative: "better", superlative: "best" },
  well: { comparative: "better", superlative: "best" },
  bad: { comparative: "worse", superlative: "worst" },
  badly: { comparative: "worse", superlative: "worst" },
  ill: { comparative: "worse", superlative: "worst" },
  many: { comparative: "more", superlative: "most" },
  much: { comparative: "more", superlative: "most" },
  little: { comparative: "less", superlative: "least" },
  far: { comparative: "farther", superlative: "farthest" },
  old: { comparative: "older", superlative: "oldest" }
};
var NON_GRADABLE_ADJ_ADV = /* @__PURE__ */ new Set([
  "dead",
  "alive",
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "annual",
  "main",
  "only",
  "wooden",
  "golden",
  "national",
  "international",
  "local",
  "global",
  "digital",
  "electronic",
  "public",
  "private",
  "single",
  "double",
  "married",
  "pregnant",
  "unique",
  "perfect",
  "entire",
  "whole",
  "here",
  "there",
  "now",
  "then",
  "today",
  "tomorrow",
  "yesterday",
  "always",
  "never",
  "often",
  "sometimes",
  "usually",
  "already",
  "still",
  "yet",
  "too",
  "also",
  "very",
  "quite",
  "almost",
  "just",
  "only",
  "even",
  "really",
  "actually",
  "however",
  "therefore",
  "instead",
  "perhaps",
  "maybe",
  "probably",
  "especially",
  "particularly",
  "finally",
  "suddenly"
]);
function countHeuristicSyllables(word) {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}
function deriveNounPlural(norm) {
  if (UNCOUNTABLE_NOUNS.has(norm)) return void 0;
  if (IRREGULAR_PLURALS[norm]) return IRREGULAR_PLURALS[norm];
  if (norm.endsWith("y") && !/[aeiou]y$/.test(norm)) {
    return norm.slice(0, -1) + "ies";
  }
  if (/(s|sh|ch|x|z)$/.test(norm)) {
    return norm + "es";
  }
  return norm + "s";
}
function deriveVerbForms(norm) {
  if (IRREGULAR_VERBS[norm]) {
    const irr = IRREGULAR_VERBS[norm];
    return {
      thirdPerson: irr.thirdPerson,
      presentParticiple: irr.presentParticiple,
      pastTense: irr.pastTense,
      pastParticiple: irr.pastParticiple
    };
  }
  let thirdPerson;
  if (norm.endsWith("y") && !/[aeiou]y$/.test(norm)) {
    thirdPerson = norm.slice(0, -1) + "ies";
  } else if (/(s|sh|ch|x|z|o)$/.test(norm)) {
    thirdPerson = norm + "es";
  } else {
    thirdPerson = norm + "s";
  }
  let presentParticiple;
  if (norm.endsWith("ie")) {
    presentParticiple = norm.slice(0, -2) + "ying";
  } else if (norm.endsWith("e") && !/(ee|oe|ye)$/.test(norm)) {
    presentParticiple = norm.slice(0, -1) + "ing";
  } else if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    presentParticiple = norm + norm.slice(-1) + "ing";
  } else {
    presentParticiple = norm + "ing";
  }
  let pastTense;
  if (norm.endsWith("e")) {
    pastTense = norm + "d";
  } else if (norm.endsWith("y") && !/[aeiou]y$/.test(norm)) {
    pastTense = norm.slice(0, -1) + "ied";
  } else if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    pastTense = norm + norm.slice(-1) + "ed";
  } else {
    pastTense = norm + "ed";
  }
  return {
    thirdPerson,
    presentParticiple,
    pastTense,
    pastParticiple: pastTense
  };
}
function deriveAdjAdvForms(norm) {
  if (NON_GRADABLE_ADJ_ADV.has(norm)) return {};
  if (IRREGULAR_ADJ_ADV[norm]) {
    return { ...IRREGULAR_ADJ_ADV[norm] };
  }
  const syllables = countHeuristicSyllables(norm);
  const isSyntheticTwoSyllable = syllables === 2 && (norm.endsWith("y") && !norm.endsWith("ly") || norm === "early" || norm.endsWith("ow") || norm.endsWith("le") || norm.endsWith("er"));
  if (syllables > 1 && !isSyntheticTwoSyllable) {
    return {};
  }
  if (norm.endsWith("e")) {
    return { comparative: `${norm}r`, superlative: `${norm}st` };
  }
  if (norm.endsWith("y") && !/[aeiou]y$/.test(norm)) {
    const stem = norm.slice(0, -1);
    return { comparative: `${stem}ier`, superlative: `${stem}iest` };
  }
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    const doubled = norm + norm.slice(-1);
    return { comparative: `${doubled}er`, superlative: `${doubled}est` };
  }
  return { comparative: `${norm}er`, superlative: `${norm}est` };
}
function parseYoudaoWfs(wfs) {
  if (!Array.isArray(wfs)) return {};
  const NAME_TO_KEY = {
    \u590D\u6570: "plural",
    \u7B2C\u4E09\u4EBA\u79F0\u5355\u6570: "thirdPerson",
    \u73B0\u5728\u5206\u8BCD: "presentParticiple",
    \u8FC7\u53BB\u5F0F: "pastTense",
    \u8FC7\u53BB\u5206\u8BCD: "pastParticiple",
    \u6BD4\u8F83\u7EA7: "comparative",
    \u6700\u9AD8\u7EA7: "superlative"
  };
  const result = {};
  for (const item of wfs) {
    const name = item?.wf?.name?.trim();
    const rawVal = item?.wf?.value?.trim();
    if (!name || !rawVal) continue;
    const key = NAME_TO_KEY[name];
    if (!key) continue;
    const primary = rawVal.split(/[或/,，;；]/)[0].replace(/[^a-zA-Z\s'-]/g, "").replace(/\s+/g, " ").trim();
    if (primary) {
      result[key] = primary;
    }
  }
  return result;
}
function deriveInflections(word, meanings) {
  const norm = normalizeText(word);
  if (!norm) return {};
  if (norm.includes(" ")) {
    if (!isVerbPhrase(norm, meanings)) {
      return {};
    }
    const parts = norm.split(/\s+/);
    const first = parts[0];
    const rest = parts.slice(1).join(" ");
    const firstVerb = deriveVerbForms(first);
    return {
      thirdPerson: firstVerb.thirdPerson ? `${firstVerb.thirdPerson} ${rest}` : void 0,
      presentParticiple: firstVerb.presentParticiple ? `${firstVerb.presentParticiple} ${rest}` : void 0,
      pastTense: firstVerb.pastTense ? `${firstVerb.pastTense} ${rest}` : void 0,
      pastParticiple: firstVerb.pastParticiple ? `${firstVerb.pastParticiple} ${rest}` : void 0
    };
  }
  const posFlags = extractPosFlags(meanings);
  if (posFlags.hasKnownPos) {
    const result = {};
    if (posFlags.hasNoun && !posFlags.hasUncountableOnly) {
      const plural = deriveNounPlural(norm);
      if (plural) result.plural = plural;
    }
    if (posFlags.hasVerb) {
      Object.assign(result, deriveVerbForms(norm));
    }
    if (posFlags.hasAdj || posFlags.hasAdv) {
      Object.assign(result, deriveAdjAdvForms(norm));
    }
    return result;
  }
  if (IRREGULAR_VERBS[norm]) {
    return { ...IRREGULAR_VERBS[norm] };
  }
  if (IRREGULAR_ADJ_ADV[norm]) {
    return { ...IRREGULAR_ADJ_ADV[norm] };
  }
  if (IRREGULAR_PLURALS[norm]) {
    return { plural: IRREGULAR_PLURALS[norm] };
  }
  return {};
}
function findTargetInSentence(sentence, targetText, inflections) {
  const candidates = [
    targetText,
    inflections.pastTense,
    inflections.pastParticiple,
    inflections.presentParticiple,
    inflections.thirdPerson,
    inflections.plural,
    inflections.comparative,
    inflections.superlative
  ].filter((c) => Boolean(c && typeof c === "string"));
  for (const cand of candidates) {
    const escaped = cand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`\\b${escaped}\\b`, "i");
    const match2 = sentence.match(regex);
    if (match2) {
      return match2[0];
    }
  }
  return targetText;
}
async function enrichWord(rawText, aiBinding) {
  const text = rawText.trim().replace(/\s+/g, " ");
  const normalizedText = normalizeText(text);
  const isPhrase = text.includes(" ");
  let syllables = heuristicSyllableSplit(text);
  let phoneticUs = "";
  let phoneticUk = "";
  let audioUsUrl = `/api/speech/tts?text=${encodeURIComponent(text)}&accent=us`;
  let audioUkUrl = `/api/speech/tts?text=${encodeURIComponent(text)}&accent=uk`;
  let meanings = [];
  let etymology = "";
  let youdaoInflections = {};
  let hasYoudaoEcEntry = false;
  let aiInflections = {};
  let rawExamples = [];
  let homophones = COMMON_HOMOPHONE_MAP[normalizedText] || [];
  let examples = [];
  let tags = [];
  try {
    const youdaoUrl = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(normalizedText)}`;
    const ydResp = await fetch(youdaoUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
      },
      signal: AbortSignal.timeout(3500)
    });
    if (ydResp.ok) {
      const data = await ydResp.json();
      const ydEtym = data?.etym?.etyms?.zh?.[0]?.value;
      const ydRels = data?.rel_word?.rels;
      etymology = formatYoudaoEtymology(ydEtym, ydRels);
      const ec = data?.ec;
      if (ec?.word && ec.word[0]) {
        hasYoudaoEcEntry = true;
        const w = ec.word[0];
        if (w.usphone) phoneticUs = `/${w.usphone}/`;
        if (w.ukphone) phoneticUk = `/${w.ukphone}/`;
        youdaoInflections = parseYoudaoWfs(w.wfs);
        if (Array.isArray(w.trs)) {
          for (const trGroup of w.trs) {
            for (const tr of trGroup.tr || []) {
              const rawStr = tr?.l?.i?.[0] || "";
              const parsed = parseMeaningString(rawStr, isPhrase);
              if (parsed && !meanings.some((m) => m.zh === parsed.zh)) {
                meanings.push(parsed);
              }
            }
          }
        }
      }
      if (meanings.length === 0 && data?.web_trans?.["web-translation"]) {
        const wtList = data.web_trans["web-translation"];
        if (Array.isArray(wtList)) {
          for (const item of wtList) {
            const transArr = item.trans;
            if (Array.isArray(transArr)) {
              for (const t of transArr) {
                const val = (t.value || "").replace(/<[^>]+>/g, "").trim();
                if (val && hasChinese(val) && !val.includes("...") && val.length <= 20) {
                  const cleanZh = val.replace(/[…\.\s]+$/, "").trim();
                  if (cleanZh && !isPlaceholderMeaning(cleanZh) && !meanings.some((m) => m.zh === cleanZh)) {
                    meanings.push({
                      pos: isPhrase ? "phr." : "n./v.",
                      zh: cleanZh
                    });
                  }
                }
              }
            }
            if (meanings.length >= 2) break;
          }
        }
      }
      if (Array.isArray(ec?.exam_type)) {
        tags = ec.exam_type.filter((t) => typeof t === "string");
      }
      const blngPairs = data?.blng_sents_part?.["sentence-pair"];
      if (Array.isArray(blngPairs)) {
        for (const pair of blngPairs.slice(0, 3)) {
          const en = pair.sentence || pair["sentence-eng"]?.replace(/<[^>]+>/g, "");
          const zh = pair["sentence-translation"];
          if (en && zh && hasChinese(zh) && !isPlaceholderExample(zh)) {
            rawExamples.push({ en: en.trim(), zh: zh.trim() });
          }
        }
      }
    }
  } catch {
  }
  if (meanings.length === 0 || !meanings.some((m) => hasChinese(m.zh) && !isPlaceholderMeaning(m.zh))) {
    try {
      const suggestUrl = `https://dict.youdao.com/suggest?num=1&doctype=json&q=${encodeURIComponent(normalizedText)}`;
      const sugResp = await fetch(suggestUrl, {
        signal: AbortSignal.timeout(2500)
      });
      if (sugResp.ok) {
        const sugData = await sugResp.json();
        const entries = sugData?.data?.entries;
        if (Array.isArray(entries) && entries[0]?.explain) {
          const rawExplain = entries[0].explain;
          if (hasChinese(rawExplain)) {
            const parts = rawExplain.split(/[;；]/).map((s) => s.trim()).filter(Boolean);
            for (const part of parts) {
              const parsed = parseMeaningString(part, isPhrase);
              if (parsed && !meanings.some((m) => m.zh === parsed.zh)) {
                meanings.push(parsed);
              }
            }
          }
        }
      }
    } catch {
    }
  }
  if (isPhrase && !etymology) {
    const coreWord = extractCoreWordFromPhrase(normalizedText);
    if (coreWord) {
      try {
        const coreUrl = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(coreWord)}`;
        const coreResp = await fetch(coreUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
          },
          signal: AbortSignal.timeout(2500)
        });
        if (coreResp.ok) {
          const coreData = await coreResp.json();
          const coreEtym = coreData?.etym?.etyms?.zh?.[0]?.value;
          const coreRels = coreData?.rel_word?.rels;
          etymology = formatYoudaoEtymology(coreEtym, coreRels, coreWord);
        }
      } catch {
      }
    }
  }
  if (aiBinding && typeof aiBinding.run === "function") {
    try {
      const prompt = `You are an expert English-Chinese bilingual lexicographer.
Provide structured vocabulary JSON for the English word or phrase: "${text}".
IMPORTANT: All 'zh' fields in meanings, examples, and 'etymology' MUST be written in fluent Simplified Chinese (\u7B80\u4F53\u4E2D\u6587). DO NOT return English definitions in 'zh' or 'etymology'.
Output valid JSON only with keys:
- syllables: string with syllable dots like "in\xB7for\xB7ma\xB7tion"
- phoneticUs: string like "/.../"
- meanings: array of { pos: string, zh: string } where zh MUST be Simplified Chinese
- etymology: string in Simplified Chinese explaining word roots/affixes (or phrase core word root & structure)
- inflections: ONLY include forms valid for the word's actual part of speech!
  * Verb (v./vt./vi.): thirdPerson, presentParticiple, pastTense, pastParticiple ONLY.
  * Countable noun (n.): plural ONLY (omit if uncountable such as "information").
  * Gradable adjective/adverb (adj./adv.): comparative, superlative ONLY.
  * Prepositions, conjunctions, pronouns, non-verb phrases: return {}.
  * NEVER invent verb tenses for nouns/adjectives/adverbs, and omit inapplicable keys.
- homophones: array of strings of valid homophones (e.g. right -> ["write"])
- examples: array of { en: string, zh: string, targetInSentence: string } where zh MUST be fluent Chinese translation of the sentence, targetInSentence is the exact form in 'en'.
DO NOT return any markdown formatting.`;
      const aiResp = await aiBinding.run("@cf/meta/llama-3.1-8b-instruct", {
        messages: [{ role: "user", content: prompt }],
        max_tokens: 900
      });
      if (aiResp && aiResp.response) {
        const cleaned = aiResp.response.replace(/```json/g, "").replace(/```/g, "").trim();
        const parsed = JSON.parse(cleaned);
        if (parsed.syllables) syllables = parsed.syllables;
        if (parsed.phoneticUs) phoneticUs = parsed.phoneticUs;
        if (Array.isArray(parsed.meanings)) {
          const validAiMeanings = parsed.meanings.filter(
            (m) => m && hasChinese(m.zh) && !isPlaceholderMeaning(m.zh)
          );
          if (validAiMeanings.length > 0 && meanings.length === 0) {
            meanings = validAiMeanings;
          }
        }
        if (!etymology && typeof parsed.etymology === "string" && hasChinese(parsed.etymology)) {
          etymology = parsed.etymology.trim();
        }
        if (parsed.inflections && typeof parsed.inflections === "object") {
          aiInflections = parsed.inflections;
        }
        if (Array.isArray(parsed.homophones)) homophones = parsed.homophones;
        if (Array.isArray(parsed.examples)) {
          const validAiExamples = parsed.examples.filter(
            (e) => e && e.en && hasChinese(e.zh) && !isPlaceholderExample(e.zh)
          );
          if (validAiExamples.length > 0 && rawExamples.length === 0) {
            examples = validAiExamples;
          }
        }
      }
    } catch {
    }
  }
  meanings = meanings.filter((m) => hasChinese(m.zh) && !isPlaceholderMeaning(m.zh));
  if (meanings.length === 0) {
    meanings = [{ pos: isPhrase ? "phr." : "n./v.", zh: "\uFF08\u6682\u65E0\u4E2D\u6587\u91CA\u4E49\uFF0C\u8BF7\u624B\u52A8\u8F93\u5165\uFF09" }];
  }
  const hasYoudaoWfs = Object.keys(youdaoInflections).length > 0;
  const hasAiInflections = Object.keys(aiInflections).length > 0;
  let inflections;
  if (hasYoudaoWfs) {
    inflections = { ...aiInflections, ...youdaoInflections };
  } else if (hasAiInflections) {
    inflections = { ...aiInflections };
  } else if (isPhrase || !hasYoudaoEcEntry || Object.keys(deriveInflections(text, meanings)).length > 0) {
    inflections = deriveInflections(text, meanings);
  } else {
    inflections = {};
  }
  inflections = filterInflectionsByPos(text, inflections, meanings);
  if (rawExamples.length > 0) {
    examples = rawExamples.map((pair) => ({
      en: pair.en,
      zh: pair.zh,
      targetInSentence: findTargetInSentence(pair.en, text, inflections)
    }));
  }
  if (!etymology || !hasChinese(etymology)) {
    etymology = analyzeWordMorphology(text);
  }
  examples = examples.filter((ex) => hasChinese(ex.zh) && !isPlaceholderExample(ex.zh));
  if (examples.length === 0) {
    examples = [
      {
        en: `This is an example sentence for ${text}.`,
        zh: `\u8FD9\u662F\u5173\u4E8E ${text} \u7684\u4F8B\u53E5\u3002`,
        targetInSentence: text
      }
    ];
  }
  return {
    text,
    normalizedText,
    syllables,
    phoneticUs: phoneticUs || `/${normalizedText}/`,
    phoneticUk: phoneticUk || phoneticUs || `/${normalizedText}/`,
    audioUsUrl,
    audioUkUrl,
    meanings,
    etymology,
    inflections,
    homophones,
    examples,
    tags
  };
}

// shared/ebbinghaus.ts
function getTodayDateStr(date = /* @__PURE__ */ new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// functions/api/routes/words.ts
var wordsRouter = new Hono3();
wordsRouter.use("*", authMiddleware);
function buildFreshProgress(userId, normalizedText, now) {
  return {
    userId,
    normalizedText,
    status: "unlearned",
    ebbinghausStage: 0,
    nextReviewDate: null,
    lastStudiedAt: null,
    lastReviewedDate: null,
    studyCheckpoint: null,
    totalReviewCount: 0,
    errorCount: 0,
    stageResetCount: 0,
    lastErrorStep: null,
    updatedAt: now
  };
}
function buildResetProgressStmt(db, userId, normalizedText, now) {
  return db.prepare(
    `INSERT INTO user_word_progress (
        user_id, normalized_text, status, ebbinghaus_stage, next_review_date,
        last_studied_at, last_reviewed_date, study_checkpoint_json,
        total_review_count, error_count, stage_reset_count, last_error_step,
        updated_at
      ) VALUES (?, ?, 'unlearned', 0, NULL, NULL, NULL, NULL, 0, 0, 0, NULL, ?)
      ON CONFLICT(user_id, normalized_text) DO UPDATE SET
        status = 'unlearned',
        ebbinghaus_stage = 0,
        next_review_date = NULL,
        last_studied_at = NULL,
        last_reviewed_date = NULL,
        study_checkpoint_json = NULL,
        total_review_count = 0,
        error_count = 0,
        stage_reset_count = 0,
        last_error_step = NULL,
        updated_at = excluded.updated_at`
  ).bind(userId, normalizedText, now);
}
function mapRowToWordItem(r) {
  return {
    id: r.id,
    userId: r.user_id,
    text: r.text,
    normalizedText: r.normalized_text,
    syllables: r.syllables,
    phoneticUs: r.phonetic_us,
    phoneticUk: r.phonetic_uk,
    audioUsUrl: r.audio_us_url,
    audioUkUrl: r.audio_uk_url,
    meanings: JSON.parse(r.meanings_json || "[]"),
    etymology: r.etymology || "",
    inflections: JSON.parse(r.inflections_json || "{}"),
    homophones: JSON.parse(r.homophones_json || "[]"),
    examples: JSON.parse(r.examples_json || "[]"),
    tags: JSON.parse(r.tags_json || "[]"),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}
wordsRouter.post("/enrich", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { text } = body;
  if (!text || typeof text !== "string" || !text.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "\u8BF7\u8F93\u5165\u8981\u8865\u5168\u7684\u5355\u8BCD\u6216\u8BCD\u7EC4" }, 400);
  }
  const enriched = await enrichWord(text, c.env.AI);
  return c.json({ word: enriched });
});
wordsRouter.get("/", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const query = c.req.query("q")?.trim().toLowerCase();
  const tag2 = c.req.query("tag")?.trim();
  const dateFilter = c.req.query("date")?.trim();
  let sql = "SELECT * FROM user_words WHERE user_id = ?";
  const params = [user.id];
  if (query) {
    sql += " AND (normalized_text LIKE ? OR meanings_json LIKE ?)";
    params.push(`%${query}%`, `%${query}%`);
  }
  if (tag2) {
    sql += " AND tags_json LIKE ?";
    params.push(`%"${tag2}"%`);
  }
  sql += " ORDER BY created_at DESC";
  const rows = await db.prepare(sql).bind(...params).all();
  let words = rows.results.map(mapRowToWordItem);
  if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
    words = words.filter((w) => getTodayDateStr(new Date(w.createdAt)) === dateFilter);
  }
  return c.json({ words });
});
async function upsertUserWord(db, ai, userId, body, options) {
  const trimmedText = typeof body.text === "string" ? body.text.trim().replace(/\s+/g, " ") : "";
  if (!trimmedText) {
    throw new Error("EMPTY_WORD_TEXT");
  }
  const normalizedText = normalizeText(trimmedText);
  const now = Date.now();
  const freshProgress = buildFreshProgress(userId, normalizedText, now);
  const hasBodyMeanings = Array.isArray(body.meanings) && body.meanings.some((m) => typeof m?.zh === "string" && m.zh.trim().length > 0);
  const hasBodyExamples = Array.isArray(body.examples) && body.examples.some((ex) => typeof ex?.en === "string" && ex.en.trim().length > 0);
  const hasBodyPhonetic = typeof body.phoneticUs === "string" && body.phoneticUs.trim().length > 0;
  const needsEnrichForNew = !hasBodyMeanings || !hasBodyExamples && !hasBodyPhonetic;
  const existing = await db.prepare("SELECT * FROM user_words WHERE user_id = ? AND normalized_text = ?").bind(userId, normalizedText).first();
  if (existing) {
    if (options?.skipIfExists) {
      return {
        word: mapRowToWordItem(existing),
        progress: null,
        isExistingReset: false,
        skipped: true
      };
    }
    const existingMeanings = JSON.parse(existing.meanings_json || "[]");
    const existingTags = JSON.parse(existing.tags_json || "[]");
    const shouldEnrich = !hasBodyMeanings && (!existing.etymology || existingMeanings.length === 0) || hasBodyMeanings && !hasBodyExamples && !existing.phonetic_us;
    const enriched2 = shouldEnrich ? await enrichWord(trimmedText, ai) : null;
    const nextText = trimmedText;
    const nextSyllables = typeof body.syllables === "string" && body.syllables.trim() || enriched2?.syllables || existing.syllables || trimmedText;
    const nextPhoneticUs = typeof body.phoneticUs === "string" && body.phoneticUs.trim() || enriched2?.phoneticUs || existing.phonetic_us || "";
    const nextPhoneticUk = typeof body.phoneticUk === "string" && body.phoneticUk.trim() || enriched2?.phoneticUk || existing.phonetic_uk || nextPhoneticUs;
    const nextAudioUsUrl = body.audioUsUrl || enriched2?.audioUsUrl || existing.audio_us_url || `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=us`;
    const nextAudioUkUrl = body.audioUkUrl || enriched2?.audioUkUrl || existing.audio_uk_url || `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=uk`;
    const nextMeanings = hasBodyMeanings ? body.meanings : enriched2?.meanings && enriched2.meanings.length > 0 ? enriched2.meanings : existingMeanings;
    const nextInflections = body.inflections && typeof body.inflections === "object" && hasBodyMeanings ? body.inflections : enriched2?.inflections || JSON.parse(existing.inflections_json || "{}");
    const nextHomophones = Array.isArray(body.homophones) && body.homophones.length > 0 ? body.homophones : enriched2?.homophones || JSON.parse(existing.homophones_json || "[]");
    const nextExamples = Array.isArray(body.examples) && body.examples.some((ex) => typeof ex?.en === "string" && ex.en.trim()) ? body.examples : enriched2?.examples || JSON.parse(existing.examples_json || "[]");
    const nextTags = Array.isArray(body.tags) && body.tags.length > 0 ? body.tags : existingTags.length > 0 ? existingTags : enriched2?.tags || [];
    const nextEtymology = typeof body.etymology === "string" && body.etymology.trim() || enriched2?.etymology || typeof existing.etymology === "string" && existing.etymology.trim() || analyzeWordMorphology(trimmedText);
    await db.batch([
      db.prepare(
        `UPDATE user_words SET
            text = ?, normalized_text = ?, syllables = ?, phonetic_us = ?, phonetic_uk = ?,
            audio_us_url = ?, audio_uk_url = ?, meanings_json = ?,
            inflections_json = ?, homophones_json = ?, examples_json = ?,
            tags_json = ?, created_at = ?, updated_at = ?, etymology = ?
           WHERE id = ? AND user_id = ?`
      ).bind(
        nextText,
        normalizedText,
        nextSyllables,
        nextPhoneticUs,
        nextPhoneticUk,
        nextAudioUsUrl,
        nextAudioUkUrl,
        JSON.stringify(nextMeanings),
        JSON.stringify(nextInflections),
        JSON.stringify(nextHomophones),
        JSON.stringify(nextExamples),
        JSON.stringify(nextTags),
        now,
        now,
        nextEtymology,
        existing.id,
        userId
      ),
      buildResetProgressStmt(db, userId, normalizedText, now)
    ]);
    const word2 = {
      id: existing.id,
      userId,
      text: nextText,
      normalizedText,
      syllables: nextSyllables,
      phoneticUs: nextPhoneticUs,
      phoneticUk: nextPhoneticUk,
      audioUsUrl: nextAudioUsUrl,
      audioUkUrl: nextAudioUkUrl,
      meanings: nextMeanings,
      etymology: nextEtymology,
      inflections: nextInflections,
      homophones: nextHomophones,
      examples: nextExamples,
      tags: nextTags,
      createdAt: now,
      updatedAt: now
    };
    return { word: word2, progress: freshProgress, isExistingReset: true, skipped: false };
  }
  const enriched = needsEnrichForNew ? await enrichWord(trimmedText, ai) : null;
  const wordId = crypto.randomUUID();
  const audioUsUrl = body.audioUsUrl || enriched?.audioUsUrl || `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=us`;
  const audioUkUrl = body.audioUkUrl || enriched?.audioUkUrl || `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=uk`;
  const meanings = hasBodyMeanings ? body.meanings : enriched?.meanings || [];
  const rawInflections = body.inflections && typeof body.inflections === "object" && Object.keys(body.inflections).length > 0 ? body.inflections : enriched?.inflections || {};
  const inflections = filterInflectionsByPos(trimmedText, rawInflections, meanings);
  const homophones = Array.isArray(body.homophones) && body.homophones.length > 0 ? body.homophones : enriched?.homophones || [];
  const examples = Array.isArray(body.examples) && body.examples.some((ex) => typeof ex?.en === "string" && ex.en.trim()) ? body.examples : enriched?.examples || [];
  const tags = Array.isArray(body.tags) && body.tags.length > 0 ? body.tags : enriched?.tags || [];
  const syllables = typeof body.syllables === "string" && body.syllables.trim() || enriched?.syllables || trimmedText;
  const phoneticUs = typeof body.phoneticUs === "string" && body.phoneticUs.trim() || enriched?.phoneticUs || "";
  const phoneticUk = typeof body.phoneticUk === "string" && body.phoneticUk.trim() || enriched?.phoneticUk || phoneticUs;
  const etymology = typeof body.etymology === "string" && body.etymology.trim() || enriched?.etymology || analyzeWordMorphology(trimmedText);
  await db.batch([
    db.prepare(
      `INSERT INTO user_words (
          id, user_id, text, normalized_text, syllables,
          phonetic_us, phonetic_uk, audio_us_url, audio_uk_url,
          meanings_json, inflections_json, homophones_json, examples_json, tags_json,
          created_at, updated_at, etymology
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      wordId,
      userId,
      trimmedText,
      normalizedText,
      syllables,
      phoneticUs,
      phoneticUk,
      audioUsUrl,
      audioUkUrl,
      JSON.stringify(meanings),
      JSON.stringify(inflections),
      JSON.stringify(homophones),
      JSON.stringify(examples),
      JSON.stringify(tags),
      now,
      now,
      etymology
    ),
    buildResetProgressStmt(db, userId, normalizedText, now)
  ]);
  const word = {
    id: wordId,
    userId,
    text: trimmedText,
    normalizedText,
    syllables,
    phoneticUs,
    phoneticUk,
    audioUsUrl,
    audioUkUrl,
    meanings,
    etymology,
    inflections,
    homophones,
    examples,
    tags,
    createdAt: now,
    updatedAt: now
  };
  return { word, progress: freshProgress, isExistingReset: false, skipped: false };
}
wordsRouter.post("/", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.text !== "string" || !body.text.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "\u5355\u8BCD/\u8BCD\u7EC4\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A" }, 400);
  }
  const result = await upsertUserWord(db, c.env.AI, user.id, body);
  return c.json(result, result.isExistingReset ? 200 : 201);
});
wordsRouter.post("/batch", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const rawItems = Array.isArray(body.items) ? body.items : Array.isArray(body.texts) ? body.texts.map((t) => ({ text: t })) : [];
  const seen = /* @__PURE__ */ new Set();
  const uniqueItems = [];
  for (const item of rawItems) {
    if (!item || typeof item.text !== "string") continue;
    const cleaned = item.text.trim().replace(/\s+/g, " ");
    if (!cleaned) continue;
    const norm = normalizeText(cleaned);
    if (!seen.has(norm)) {
      seen.add(norm);
      uniqueItems.push({ text: cleaned, meanings: item.meanings });
    }
  }
  if (uniqueItems.length === 0) {
    return c.json({ error: "BAD_REQUEST", message: "\u8BF7\u8F93\u5165\u81F3\u5C11\u4E00\u4E2A\u6709\u6548\u7684\u5355\u8BCD\u6216\u8BCD\u7EC4" }, 400);
  }
  if (uniqueItems.length > 30) {
    return c.json({ error: "BAD_REQUEST", message: "\u5355\u6B21\u6279\u91CF\u5BFC\u5165\u6700\u591A 30 \u4E2A\u8BCD\u6761" }, 400);
  }
  const savedWords = [];
  const savedProgress = [];
  const skippedTexts = [];
  let addedCount = 0;
  for (const item of uniqueItems) {
    const res = await upsertUserWord(db, c.env.AI, user.id, item, { skipIfExists: true });
    if (res.skipped) {
      skippedTexts.push(res.word.text);
    } else {
      savedWords.push(res.word);
      if (res.progress) savedProgress.push(res.progress);
      addedCount++;
    }
  }
  return c.json(
    {
      success: true,
      words: savedWords,
      progressList: savedProgress,
      addedCount,
      skippedCount: skippedTexts.length,
      skippedTexts
    },
    201
  );
});
wordsRouter.put("/:wordId", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const wordId = c.req.param("wordId");
  const body = await c.req.json().catch(() => ({}));
  const existing = await db.prepare("SELECT * FROM user_words WHERE id = ? AND user_id = ?").bind(wordId, user.id).first();
  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "\u8BCD\u6761\u4E0D\u5B58\u5728\u6216\u65E0\u6743\u7F16\u8F91" }, 404);
  }
  const nextText = typeof body.text === "string" && body.text.trim() ? body.text.trim().replace(/\s+/g, " ") : existing.text;
  const nextNormalized = normalizeText(nextText);
  if (nextNormalized !== existing.normalized_text) {
    const dup = await db.prepare("SELECT id, text FROM user_words WHERE user_id = ? AND normalized_text = ?").bind(user.id, nextNormalized).first();
    if (dup && dup.id !== wordId) {
      return c.json(
        {
          error: "DUPLICATE_WORD",
          message: `\u8BCD\u6761 "${dup.text}" \u5DF2\u5B58\u5728\u4E8E\u60A8\u7684\u8BCD\u5E93\u4E2D`,
          existingId: dup.id
        },
        409
      );
    }
  }
  const now = Date.now();
  const nextSyllables = body.syllables || nextText;
  const nextPhoneticUs = body.phoneticUs ?? existing.phonetic_us ?? "";
  const nextPhoneticUk = body.phoneticUk ?? existing.phonetic_uk ?? "";
  const nextAudioUsUrl = body.audioUsUrl || (nextNormalized !== existing.normalized_text ? `/api/speech/tts?text=${encodeURIComponent(nextText)}&accent=us` : existing.audio_us_url);
  const nextAudioUkUrl = body.audioUkUrl || (nextNormalized !== existing.normalized_text ? `/api/speech/tts?text=${encodeURIComponent(nextText)}&accent=uk` : existing.audio_uk_url);
  const nextMeanings = Array.isArray(body.meanings) ? body.meanings : JSON.parse(existing.meanings_json || "[]");
  const nextEtymology = typeof body.etymology === "string" ? body.etymology.trim() : existing.etymology || "";
  const nextInflections = body.inflections && typeof body.inflections === "object" ? body.inflections : JSON.parse(existing.inflections_json || "{}");
  const nextHomophones = Array.isArray(body.homophones) ? body.homophones : JSON.parse(existing.homophones_json || "[]");
  const nextExamples = Array.isArray(body.examples) ? body.examples : JSON.parse(existing.examples_json || "[]");
  const nextTags = Array.isArray(body.tags) ? body.tags : JSON.parse(existing.tags_json || "[]");
  const statements = [
    db.prepare(
      `UPDATE user_words SET
          text = ?, normalized_text = ?, syllables = ?, phonetic_us = ?, phonetic_uk = ?,
          audio_us_url = ?, audio_uk_url = ?, meanings_json = ?,
          inflections_json = ?, homophones_json = ?, examples_json = ?,
          tags_json = ?, updated_at = ?, etymology = ?
         WHERE id = ? AND user_id = ?`
    ).bind(
      nextText,
      nextNormalized,
      nextSyllables,
      nextPhoneticUs,
      nextPhoneticUk,
      nextAudioUsUrl,
      nextAudioUkUrl,
      JSON.stringify(nextMeanings),
      JSON.stringify(nextInflections),
      JSON.stringify(nextHomophones),
      JSON.stringify(nextExamples),
      JSON.stringify(nextTags),
      now,
      nextEtymology,
      wordId,
      user.id
    )
  ];
  if (nextNormalized !== existing.normalized_text) {
    statements.push(
      db.prepare(
        "UPDATE user_word_progress SET normalized_text = ?, updated_at = ? WHERE user_id = ? AND normalized_text = ?"
      ).bind(nextNormalized, now, user.id, existing.normalized_text)
    );
  }
  await db.batch(statements);
  const word = {
    id: wordId,
    userId: user.id,
    text: nextText,
    normalizedText: nextNormalized,
    syllables: nextSyllables,
    phoneticUs: nextPhoneticUs,
    phoneticUk: nextPhoneticUk,
    audioUsUrl: nextAudioUsUrl,
    audioUkUrl: nextAudioUkUrl,
    meanings: nextMeanings,
    etymology: nextEtymology,
    inflections: nextInflections,
    homophones: nextHomophones,
    examples: nextExamples,
    tags: nextTags,
    createdAt: existing.created_at,
    updatedAt: now
  };
  return c.json({ success: true, message: "\u8BCD\u6761\u66F4\u65B0\u6210\u529F", word });
});
wordsRouter.delete("/:wordId", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const wordId = c.req.param("wordId");
  const existing = await db.prepare("SELECT id, normalized_text FROM user_words WHERE id = ? AND user_id = ?").bind(wordId, user.id).first();
  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "\u8BCD\u6761\u4E0D\u5B58\u5728\u6216\u65E0\u6743\u5220\u9664" }, 404);
  }
  await db.batch([
    db.prepare("DELETE FROM user_words WHERE id = ? AND user_id = ?").bind(wordId, user.id),
    db.prepare("DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?").bind(user.id, existing.normalized_text)
  ]);
  return c.json({
    success: true,
    message: "\u8BCD\u6761\u5DF2\u5220\u9664",
    normalizedText: existing.normalized_text
  });
});
wordsRouter.get("/stats", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const today = getTodayDateStr();
  const totalWordsRow = await db.prepare("SELECT COUNT(*) as count FROM user_words WHERE user_id = ?").bind(user.id).first();
  const totalWords = totalWordsRow?.count || 0;
  const progressRows = await db.prepare(
    `SELECT p.status, p.next_review_date, p.last_reviewed_date, p.last_studied_at
       FROM user_word_progress p
       INNER JOIN user_words uw ON uw.user_id = p.user_id AND uw.normalized_text = p.normalized_text
       WHERE p.user_id = ?`
  ).bind(user.id).all();
  let learningCount = 0;
  let reviewingCount = 0;
  let masteredCount = 0;
  let todayDueReviewCount = 0;
  let todayCompletedReviewCount = 0;
  let lastActiveAt = null;
  for (const p of progressRows.results) {
    if (p.last_studied_at && (!lastActiveAt || p.last_studied_at > lastActiveAt)) {
      lastActiveAt = p.last_studied_at;
    }
    if (p.status === "learning") {
      learningCount++;
    } else if (p.status === "reviewing") {
      reviewingCount++;
      if (p.next_review_date && p.next_review_date <= today) {
        todayDueReviewCount++;
      }
    } else if (p.status === "mastered") {
      masteredCount++;
    }
    if (p.last_reviewed_date === today) {
      todayCompletedReviewCount++;
    }
  }
  const unlearnedCount = Math.max(0, totalWords - learningCount - reviewingCount - masteredCount);
  const weakRows = await db.prepare(
    `SELECT p.normalized_text, p.error_count, p.stage_reset_count, p.last_error_step,
              p.ebbinghaus_stage, p.next_review_date,
              uw.text, uw.audio_us_url, uw.meanings_json
       FROM user_word_progress p
       INNER JOIN user_words uw ON uw.normalized_text = p.normalized_text AND uw.user_id = p.user_id
       WHERE p.user_id = ? AND p.error_count > 0
       ORDER BY p.error_count DESC, p.stage_reset_count DESC
       LIMIT 20`
  ).bind(user.id).all();
  const weakWords = weakRows.results.map((r) => ({
    normalizedText: r.normalized_text,
    text: r.text,
    audioUsUrl: r.audio_us_url || void 0,
    meanings: JSON.parse(r.meanings_json || "[]"),
    errorCount: r.error_count,
    stageResetCount: r.stage_reset_count,
    lastErrorStep: r.last_error_step,
    currentStage: r.ebbinghaus_stage,
    nextReviewDate: r.next_review_date
  }));
  return c.json({
    stats: {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      totalWords,
      unlearnedCount,
      learningCount,
      reviewingCount,
      masteredCount,
      todayDueReviewCount,
      todayCompletedReviewCount,
      lastActiveAt
    },
    weakWords
  });
});

// functions/api/routes/admin.ts
var adminRouter = new Hono3();
adminRouter.use("*", authMiddleware, requireRole("admin"));
var DEFAULT_NEW_USER_PASSWORD = "passw0rd";
adminRouter.get("/users", async (c) => {
  const db = c.env.DB;
  const users = await db.prepare(
    `SELECT u.id, u.username, u.display_name as displayName, u.role, u.created_at as createdAt,
              (SELECT COUNT(*) FROM user_words uw WHERE uw.user_id = u.id) as wordCount,
              (SELECT COUNT(*) FROM user_word_progress uwp WHERE uwp.user_id = u.id AND uwp.status IN ('learning', 'reviewing')) as reviewingCount,
              (SELECT COUNT(*) FROM user_word_progress uwp WHERE uwp.user_id = u.id AND uwp.status = 'mastered') as masteredCount,
              (SELECT MAX(last_studied_at) FROM user_word_progress uwp WHERE uwp.user_id = u.id) as lastActiveAt
       FROM users u
       WHERE u.role != 'admin'
       ORDER BY u.created_at DESC`
  ).all();
  return c.json({ users: users.results });
});
adminRouter.post("/users", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json().catch(() => ({}));
  const { username, displayName } = body;
  if (!username || typeof username !== "string") {
    return c.json({ error: "BAD_REQUEST", message: "\u7528\u6237\u540D\u4E0D\u80FD\u4E3A\u7A7A" }, 400);
  }
  const trimmedUsername = username.trim();
  if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(trimmedUsername)) {
    return c.json(
      { error: "BAD_REQUEST", message: "\u7528\u6237\u540D\u9700\u4E3A 2~32 \u4F4D\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\u3001\u70B9\u6216\u77ED\u6A2A\u7EBF" },
      400
    );
  }
  if (trimmedUsername.toLowerCase() === "admin") {
    return c.json({ error: "BAD_REQUEST", message: "\u8BE5\u7528\u6237\u540D\u5DF2\u88AB\u7CFB\u7EDF\u4FDD\u7559" }, 400);
  }
  const existing = await db.prepare("SELECT id FROM users WHERE username = ?").bind(trimmedUsername).first();
  if (existing) {
    return c.json({ error: "USERNAME_EXISTS", message: "\u8BE5\u7528\u6237\u540D\u5DF2\u5B58\u5728" }, 409);
  }
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(DEFAULT_NEW_USER_PASSWORD);
  const now = Date.now();
  await db.prepare(
    "INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, trimmedUsername, (displayName || trimmedUsername).trim(), passwordHash, "user", now, now).run();
  return c.json({
    user: {
      id,
      username: trimmedUsername,
      displayName: (displayName || trimmedUsername).trim(),
      role: "user",
      createdAt: now,
      updatedAt: now
    }
  }, 201);
});
adminRouter.post("/users/:userId/reset-password", async (c) => {
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const user = await db.prepare("SELECT id, role FROM users WHERE id = ?").bind(userId).first();
  if (!user) {
    return c.json({ error: "NOT_FOUND", message: "\u7528\u6237\u4E0D\u5B58\u5728" }, 404);
  }
  if (user.role === "admin") {
    return c.json({ error: "FORBIDDEN", message: "\u4E0D\u80FD\u5728\u6B64\u91CD\u7F6E\u7BA1\u7406\u5458\u5BC6\u7801" }, 403);
  }
  const newHash = await hashPassword(DEFAULT_NEW_USER_PASSWORD);
  const now = Date.now();
  await db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").bind(newHash, now, userId).run();
  return c.json({ success: true, message: `\u5BC6\u7801\u5DF2\u91CD\u7F6E\u4E3A ${DEFAULT_NEW_USER_PASSWORD}` });
});
adminRouter.delete("/users/:userId", async (c) => {
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const user = await db.prepare("SELECT id, role FROM users WHERE id = ?").bind(userId).first();
  if (!user) {
    return c.json({ error: "NOT_FOUND", message: "\u7528\u6237\u4E0D\u5B58\u5728" }, 404);
  }
  if (user.role === "admin") {
    return c.json({ error: "FORBIDDEN", message: "\u4E0D\u80FD\u5220\u9664\u7CFB\u7EDF\u7BA1\u7406\u5458\u8D26\u53F7" }, 403);
  }
  await db.batch([
    db.prepare("DELETE FROM user_words WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM user_word_progress WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM users WHERE id = ?").bind(userId)
  ]);
  return c.json({ success: true, message: "\u7528\u6237\u8D26\u53F7\u53CA\u76F8\u5173\u6570\u636E\u5DF2\u6210\u529F\u5220\u9664" });
});
adminRouter.get("/users/:userId/words", async (c) => {
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const query = c.req.query("q")?.trim().toLowerCase();
  const user = await db.prepare("SELECT id, username, display_name as displayName, role FROM users WHERE id = ?").bind(userId).first();
  if (!user || user.role === "admin") {
    return c.json({ error: "NOT_FOUND", message: "\u7528\u6237\u4E0D\u5B58\u5728" }, 404);
  }
  let sql = `SELECT uw.id, uw.user_id, uw.text, uw.normalized_text, uw.phonetic_us,
                    uw.meanings_json, uw.tags_json, uw.created_at, uw.updated_at,
                    uwp.status, uwp.ebbinghaus_stage, uwp.error_count
             FROM user_words uw
             LEFT JOIN user_word_progress uwp
               ON uwp.user_id = uw.user_id AND uwp.normalized_text = uw.normalized_text
             WHERE uw.user_id = ?`;
  const params = [userId];
  if (query) {
    sql += " AND (uw.normalized_text LIKE ? OR uw.meanings_json LIKE ?)";
    params.push(`%${query}%`, `%${query}%`);
  }
  sql += " ORDER BY uw.normalized_text ASC";
  const rows = await db.prepare(sql).bind(...params).all();
  const words = rows.results.map((r) => ({
    id: r.id,
    userId: r.user_id,
    text: r.text,
    normalizedText: r.normalized_text,
    phoneticUs: r.phonetic_us || "",
    meanings: JSON.parse(r.meanings_json || "[]"),
    tags: JSON.parse(r.tags_json || "[]"),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    status: r.status || "unlearned",
    ebbinghausStage: r.ebbinghaus_stage ?? 0,
    errorCount: r.error_count ?? 0
  }));
  return c.json({
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName
    },
    words
  });
});
adminRouter.post("/users/:userId/words", async (c) => {
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const body = await c.req.json().catch(() => ({}));
  const user = await db.prepare("SELECT id, username, display_name as displayName, role FROM users WHERE id = ?").bind(userId).first();
  if (!user || user.role === "admin") {
    return c.json({ error: "NOT_FOUND", message: "\u7528\u6237\u4E0D\u5B58\u5728" }, 404);
  }
  if (Array.isArray(body.items) || Array.isArray(body.texts)) {
    const rawItems = Array.isArray(body.items) ? body.items : body.texts.map((t) => ({ text: t }));
    const seen = /* @__PURE__ */ new Set();
    const uniqueItems = [];
    for (const item of rawItems) {
      if (!item || typeof item.text !== "string") continue;
      const cleaned = item.text.trim().replace(/\s+/g, " ");
      if (!cleaned) continue;
      const norm = normalizeText(cleaned);
      if (!seen.has(norm)) {
        seen.add(norm);
        uniqueItems.push({ text: cleaned, meanings: item.meanings });
      }
    }
    if (uniqueItems.length === 0) {
      return c.json({ error: "BAD_REQUEST", message: "\u8BF7\u8F93\u5165\u81F3\u5C11\u4E00\u4E2A\u6709\u6548\u7684\u5355\u8BCD\u6216\u8BCD\u7EC4" }, 400);
    }
    if (uniqueItems.length > 30) {
      return c.json({ error: "BAD_REQUEST", message: "\u5355\u6B21\u6700\u591A\u6279\u91CF\u6DFB\u52A0 30 \u4E2A\u8BCD\u6761" }, 400);
    }
    const savedWords = [];
    const skippedTexts = [];
    let addedCount = 0;
    for (const item of uniqueItems) {
      const res = await upsertUserWord(db, c.env.AI, userId, item, { skipIfExists: true });
      if (res.skipped) {
        skippedTexts.push(res.word.text);
      } else {
        savedWords.push(res.word);
        addedCount++;
      }
    }
    const skippedCount = skippedTexts.length;
    return c.json(
      {
        success: true,
        words: savedWords,
        addedCount,
        skippedCount,
        skippedTexts,
        message: addedCount === 0 && skippedCount > 0 ? `\u7C98\u8D34\u7684 ${skippedCount} \u4E2A\u8BCD\u6761\u5747\u5DF2\u5B58\u5728\uFF0C\u5DF2\u8DF3\u8FC7\uFF08\u672A\u8986\u76D6\uFF09` : skippedCount > 0 ? `\u5DF2\u4E3A ${user.displayName} \u65B0\u589E ${addedCount} \u4E2A\u8BCD\u6761\uFF0C\u8DF3\u8FC7 ${skippedCount} \u4E2A\u5DF2\u6709\u8BCD\u6761\uFF08\u672A\u8986\u76D6\uFF09` : `\u5DF2\u6210\u529F\u4E3A ${user.displayName} \u6DFB\u52A0 ${addedCount} \u4E2A\u8BCD\u6761`
      },
      201
    );
  }
  if (typeof body.text !== "string" || !body.text.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "\u5355\u8BCD/\u8BCD\u7EC4\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A" }, 400);
  }
  const result = await upsertUserWord(db, c.env.AI, userId, body);
  return c.json(
    {
      success: true,
      ...result,
      message: result.isExistingReset ? `\u8BCD\u6761 "${result.word.text}" \u5DF2\u5B58\u5728\uFF0C\u5DF2\u91CD\u7F6E\u4E3A\u5F85\u5B66` : `\u5DF2\u6210\u529F\u4E3A ${user.displayName} \u6DFB\u52A0\u8BCD\u6761 "${result.word.text}"`
    },
    result.isExistingReset ? 200 : 201
  );
});
adminRouter.delete("/users/:userId/words/:wordId", async (c) => {
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const wordId = c.req.param("wordId");
  const existing = await db.prepare("SELECT id, text, normalized_text FROM user_words WHERE id = ? AND user_id = ?").bind(wordId, userId).first();
  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "\u8BE5\u7528\u6237\u7684\u8BCD\u6761\u4E0D\u5B58\u5728" }, 404);
  }
  await db.batch([
    db.prepare("DELETE FROM user_words WHERE id = ? AND user_id = ?").bind(wordId, userId),
    db.prepare("DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?").bind(userId, existing.normalized_text)
  ]);
  return c.json({
    success: true,
    message: `\u5DF2\u5220\u9664\u8BCD\u6761 "${existing.text}"`,
    wordId: existing.id,
    normalizedText: existing.normalized_text
  });
});
adminRouter.post("/users/:userId/words/batch-delete", async (c) => {
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const body = await c.req.json().catch(() => ({}));
  const rawIds = body.wordIds;
  if (!Array.isArray(rawIds)) {
    return c.json({ error: "BAD_REQUEST", message: "\u8BF7\u9009\u62E9\u8981\u5220\u9664\u7684\u8BCD\u6761" }, 400);
  }
  const targetIds = new Set(
    rawIds.filter((id) => typeof id === "string" && id.trim().length > 0)
  );
  if (targetIds.size === 0) {
    return c.json({ error: "BAD_REQUEST", message: "\u8BF7\u9009\u62E9\u81F3\u5C11\u4E00\u4E2A\u8BCD\u6761" }, 400);
  }
  const user = await db.prepare("SELECT id, role FROM users WHERE id = ?").bind(userId).first();
  if (!user || user.role === "admin") {
    return c.json({ error: "NOT_FOUND", message: "\u7528\u6237\u4E0D\u5B58\u5728" }, 404);
  }
  const allUserWords = await db.prepare("SELECT id, normalized_text FROM user_words WHERE user_id = ?").bind(userId).all();
  const matched = allUserWords.results.filter((w) => targetIds.has(w.id));
  if (matched.length === 0) {
    return c.json({ error: "NOT_FOUND", message: "\u672A\u627E\u5230\u53EF\u5220\u9664\u7684\u8BCD\u6761" }, 404);
  }
  const statements = [];
  for (const w of matched) {
    statements.push(
      db.prepare("DELETE FROM user_words WHERE id = ? AND user_id = ?").bind(w.id, userId),
      db.prepare("DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?").bind(userId, w.normalized_text)
    );
  }
  await db.batch(statements);
  return c.json({
    success: true,
    message: `\u5DF2\u6210\u529F\u5220\u9664 ${matched.length} \u4E2A\u8BCD\u6761`,
    deletedCount: matched.length,
    deletedIds: matched.map((w) => w.id)
  });
});

// functions/api/routes/sync.ts
var syncRouter = new Hono3();
syncRouter.use("*", authMiddleware);
syncRouter.get("/pull", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const wordRows = await db.prepare(
    `SELECT * FROM user_words
       WHERE user_id = ?
       ORDER BY created_at ASC`
  ).bind(user.id).all();
  const words = wordRows.results.map((r) => ({
    id: r.id,
    userId: r.user_id,
    text: r.text,
    normalizedText: r.normalized_text,
    syllables: r.syllables,
    phoneticUs: r.phonetic_us,
    phoneticUk: r.phonetic_uk,
    audioUsUrl: r.audio_us_url,
    audioUkUrl: r.audio_uk_url,
    meanings: JSON.parse(r.meanings_json || "[]"),
    etymology: r.etymology || "",
    inflections: JSON.parse(r.inflections_json || "{}"),
    homophones: JSON.parse(r.homophones_json || "[]"),
    examples: JSON.parse(r.examples_json || "[]"),
    tags: JSON.parse(r.tags_json || "[]"),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }));
  const progressRows = await db.prepare("SELECT * FROM user_word_progress WHERE user_id = ?").bind(user.id).all();
  const progressList = progressRows.results.map((r) => ({
    userId: r.user_id,
    normalizedText: r.normalized_text,
    status: r.status,
    ebbinghausStage: r.ebbinghaus_stage,
    nextReviewDate: r.next_review_date,
    lastStudiedAt: r.last_studied_at,
    lastReviewedDate: r.last_reviewed_date,
    studyCheckpoint: r.study_checkpoint_json ? JSON.parse(r.study_checkpoint_json) : null,
    totalReviewCount: r.total_review_count,
    errorCount: r.error_count,
    stageResetCount: r.stage_reset_count,
    lastErrorStep: r.last_error_step,
    updatedAt: r.updated_at
  }));
  return c.json({
    words,
    progress: progressList,
    serverTime: Date.now()
  });
});
syncRouter.post("/push", async (c) => {
  const db = c.env.DB;
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const updates = body.updates || [];
  if (!Array.isArray(updates) || updates.length === 0) {
    return c.json({ success: true, processedCount: 0 });
  }
  const now = Date.now();
  let processedCount = 0;
  for (const item of updates) {
    if (!item.normalizedText) continue;
    await db.prepare(
      `INSERT INTO user_word_progress (
          user_id, normalized_text, status, ebbinghaus_stage, next_review_date,
          last_studied_at, last_reviewed_date, study_checkpoint_json,
          total_review_count, error_count, stage_reset_count, last_error_step,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, normalized_text) DO UPDATE SET
          status = excluded.status,
          ebbinghaus_stage = excluded.ebbinghaus_stage,
          next_review_date = excluded.next_review_date,
          last_studied_at = CASE WHEN excluded.status = 'unlearned' THEN NULL ELSE COALESCE(excluded.last_studied_at, user_word_progress.last_studied_at) END,
          last_reviewed_date = CASE WHEN excluded.status = 'unlearned' THEN NULL ELSE COALESCE(excluded.last_reviewed_date, user_word_progress.last_reviewed_date) END,
          study_checkpoint_json = excluded.study_checkpoint_json,
          total_review_count = excluded.total_review_count,
          error_count = excluded.error_count,
          stage_reset_count = excluded.stage_reset_count,
          last_error_step = excluded.last_error_step,
          updated_at = excluded.updated_at
        WHERE excluded.updated_at >= user_word_progress.updated_at`
    ).bind(
      user.id,
      item.normalizedText,
      item.status || "unlearned",
      item.ebbinghausStage ?? 0,
      item.nextReviewDate || null,
      item.lastStudiedAt || null,
      item.lastReviewedDate || null,
      item.studyCheckpoint ? JSON.stringify(item.studyCheckpoint) : null,
      item.totalReviewCount ?? 0,
      item.errorCount ?? 0,
      item.stageResetCount ?? 0,
      item.lastErrorStep || null,
      item.updatedAt || now
    ).run();
    processedCount++;
  }
  return c.json({ success: true, processedCount });
});

// shared/phonetics.ts
function levenshteinDistance(s1, s2) {
  const m = s1.length;
  const n = s2.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
  }
  return dp[m][n];
}
function extractEnglishSpeechText(rawText) {
  if (!rawText || typeof rawText !== "string") return "";
  const cleaned = rawText.replace(/[^a-zA-Z0-9\s'-]/g, " ").replace(/\s+/g, " ").trim();
  return /[a-zA-Z0-9]/.test(cleaned) ? cleaned : "";
}
var BUILTIN_HOMOPHONE_GROUPS = [
  ["course", "coarse", "cores"],
  ["right", "write", "rite", "wright"],
  ["sea", "see"],
  ["sun", "son"],
  ["hear", "here"],
  ["buy", "by", "bye"],
  ["hour", "our"],
  ["flower", "flour"],
  ["piece", "peace"],
  ["wait", "weight"],
  ["tail", "tale"],
  ["road", "rode", "rowed"],
  ["pair", "pear", "pare"],
  ["stare", "stair"],
  ["meat", "meet"],
  ["weather", "whether"],
  ["their", "there", "theyre"],
  ["two", "to", "too"],
  ["four", "for", "fore"],
  ["one", "won"],
  ["eight", "ate"],
  ["know", "no"],
  ["new", "knew"],
  ["week", "weak"],
  ["wood", "would"],
  ["blue", "blew"],
  ["plain", "plane"],
  ["brake", "break"],
  ["mail", "male"],
  ["allowed", "aloud"],
  ["bored", "board"],
  ["passed", "past"],
  ["threw", "through"],
  ["wear", "where"],
  ["whole", "hole"],
  ["scene", "seen"],
  ["sent", "scent", "cent"],
  ["sight", "site", "cite"],
  ["sole", "soul"],
  ["sum", "some"],
  ["role", "roll"],
  ["root", "route"],
  ["suite", "sweet"],
  ["fair", "fare"],
  ["heal", "heel"],
  ["knight", "night"],
  ["knot", "not"],
  ["made", "maid"],
  ["main", "mane"],
  ["none", "nun"],
  ["pain", "pane"],
  ["pause", "paws"],
  ["peak", "peek"],
  ["pore", "pour"],
  ["pray", "prey"],
  ["profit", "prophet"],
  ["rain", "reign", "rein"],
  ["raise", "rays"],
  ["read", "red"],
  ["sail", "sale"],
  ["seam", "seem"],
  ["sew", "so", "sow"],
  ["soar", "sore"],
  ["stake", "steak"],
  ["steal", "steel"],
  ["principal", "principle"],
  ["waist", "waste"],
  ["way", "weigh"],
  ["which", "witch"],
  ["whose", "whos"],
  ["vary", "very"],
  ["die", "dye"],
  ["blew", "blue"],
  ["cell", "sell"],
  ["dear", "deer"],
  ["desert", "dessert"],
  ["dual", "duel"],
  ["earn", "urn"],
  ["find", "fined"],
  ["flew", "flu", "flue"],
  ["great", "grate"],
  ["grown", "groan"],
  ["guessed", "guest"],
  ["hair", "hare"],
  ["hall", "haul"],
  ["higher", "hire"],
  ["idle", "idol"],
  ["loan", "lone"],
  ["morning", "mourning"],
  ["muscle", "mussel"],
  ["patience", "patients"],
  ["pedal", "peddle"],
  ["pole", "poll"],
  ["presence", "presents"],
  ["ring", "wring"],
  ["shone", "shown"],
  ["side", "sighed"],
  ["stationary", "stationery"],
  ["tea", "tee"],
  ["team", "teem"],
  ["throne", "thrown"],
  ["tide", "tied"],
  ["toe", "tow"],
  ["vain", "vein", "vane"],
  ["wail", "whale"],
  ["warn", "worn"]
];
var HOMOPHONE_LOOKUP = /* @__PURE__ */ new Map();
for (const group of BUILTIN_HOMOPHONE_GROUPS) {
  for (const word of group) {
    let set = HOMOPHONE_LOOKUP.get(word);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      HOMOPHONE_LOOKUP.set(word, set);
    }
    for (const peer of group) {
      if (peer !== word) set.add(peer);
    }
  }
}
var NUMBER_TOKEN_MAP = {
  "0": "zero",
  "1": "one",
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine",
  "10": "ten",
  "11": "eleven",
  "12": "twelve",
  "13": "thirteen",
  "14": "fourteen",
  "15": "fifteen",
  "16": "sixteen",
  "17": "seventeen",
  "18": "eighteen",
  "19": "nineteen",
  "20": "twenty",
  "100": "hundred",
  "1000": "thousand",
  "1000000": "million",
  "1000000000": "billion"
};
var UK_TO_US_MAP = {
  humour: "humor",
  colour: "color",
  favour: "favor",
  flavour: "flavor",
  honour: "honor",
  labour: "labor",
  neighbour: "neighbor",
  rumour: "rumor",
  behaviour: "behavior",
  centre: "center",
  theatre: "theater",
  metre: "meter",
  litre: "liter",
  fibre: "fiber",
  grey: "gray",
  realise: "realize",
  organise: "organize",
  recognise: "recognize",
  apologise: "apologize",
  analyse: "analyze",
  travelling: "traveling",
  travelled: "traveled",
  cancelled: "canceled",
  programme: "program",
  defence: "defense",
  offence: "offense",
  licence: "license",
  practise: "practice",
  catalogue: "catalog",
  dialogue: "dialog",
  cheque: "check",
  tyre: "tire"
};
function sanitizeSpeechString(raw2) {
  const noNumCommas = raw2.replace(/(\d),(\d)/g, "$1$2");
  return normalizeText(noNumCommas).replace(/[-']/g, " ").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function normalizeSpokenTokens(cleaned) {
  if (!cleaned) return "";
  return cleaned.split(" ").map((tok) => {
    if (NUMBER_TOKEN_MAP[tok]) return NUMBER_TOKEN_MAP[tok];
    if (UK_TO_US_MAP[tok]) return UK_TO_US_MAP[tok];
    return tok;
  }).join(" ");
}
function buildTargetVariants(cleanTarget) {
  const base = normalizeSpokenTokens(cleanTarget);
  const variants = /* @__PURE__ */ new Set([base]);
  if (/\bsth\b/.test(base)) {
    variants.add(base.replace(/\bsth\b/g, "something"));
  }
  if (/\bsb\b/.test(base)) {
    variants.add(base.replace(/\bsb\b/g, "somebody"));
    variants.add(base.replace(/\bsb\b/g, "someone"));
  }
  if (/\boneself\b/.test(base)) {
    variants.add(base.replace(/\boneself\b/g, "yourself"));
    variants.add(base.replace(/\boneself\b/g, "myself"));
  }
  if (/\bone s\b/.test(base)) {
    variants.add(base.replace(/\bone s\b/g, "your"));
    variants.add(base.replace(/\bone s\b/g, "my"));
  }
  return Array.from(variants);
}
function toEnglishPhoneticKey(word) {
  let s = normalizeSpokenTokens(sanitizeSpeechString(word)).replace(/\s+/g, "");
  if (!s) return "";
  s = s.replace(/^kn/, "n").replace(/^wr/, "r").replace(/^gn/, "n").replace(/^ps/, "s").replace(/^wh/, "w").replace(/^x/, "z");
  s = s.replace(/x/g, "ks").replace(/eigh/g, "a").replace(/igh/g, "i").replace(/([aeiou])gh/g, "$1").replace(/ph/g, "f").replace(/tion/g, "Xn").replace(/sion/g, "Xn").replace(/cial/g, "Xl").replace(/tial/g, "Xl").replace(/tch/g, "X").replace(/sh/g, "X").replace(/ch/g, "X").replace(/ck/g, "k").replace(/qu/g, "kw").replace(/q/g, "k").replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/dge/g, "j").replace(/g(?=[eiy])/g, "j").replace(/mb$/g, "m").replace(/bt$/g, "t").replace(/z/g, "s");
  if (s.length > 2 && s.endsWith("e") && !/[aeiou]e$/.test(s)) {
    s = s.slice(0, -1);
  }
  s = s.replace(/ee|ea|ie|ei/g, "i").replace(/oo|ou|ow|ew/g, "u").replace(/ai|ay|ey/g, "a").replace(/oa|oe|au|aw/g, "o").replace(/y/g, "i").toLowerCase();
  s = s.replace(/(.)\1+/g, "$1");
  return s;
}
function scoreSinglePair(target, recognized, extraHomophones) {
  if (!recognized) return 0;
  if (target === recognized || target.replace(/\s+/g, "") === recognized.replace(/\s+/g, "")) {
    return 100;
  }
  if (!target.includes(" ") && !recognized.includes(" ")) {
    const builtinPeers = HOMOPHONE_LOOKUP.get(target);
    if (builtinPeers?.has(recognized)) {
      return 100;
    }
    if (extraHomophones.some((h) => sanitizeSpeechString(h) === recognized)) {
      return 100;
    }
  }
  const maxLen = Math.max(target.length, recognized.length);
  const charDist = levenshteinDistance(target, recognized);
  const charScore = maxLen === 0 ? 100 : Math.round(Math.max(0, 1 - charDist / maxLen) * 100);
  const pTarget = toEnglishPhoneticKey(target);
  const pRec = toEnglishPhoneticKey(recognized);
  let phoneticScore = 0;
  if (pTarget && pRec) {
    if (pTarget === pRec) {
      phoneticScore = 96;
    } else {
      const pMax = Math.max(pTarget.length, pRec.length);
      const pDist = levenshteinDistance(pTarget, pRec);
      phoneticScore = Math.round(Math.max(0, 1 - pDist / pMax) * 95);
    }
  }
  return Math.max(charScore, phoneticScore);
}
function evaluatePronunciationSimilarity(targetText, recognizedText, homophones = []) {
  const cleanTarget = sanitizeSpeechString(targetText);
  const cleanRecognized = sanitizeSpeechString(recognizedText);
  if (!cleanRecognized) {
    return { score: 0, isAccurate: false, cleanTarget, cleanRecognized };
  }
  const normalizedRec = normalizeSpokenTokens(cleanRecognized);
  const targetVariants = buildTargetVariants(cleanTarget);
  const recTokens = normalizedRec.split(" ").filter(Boolean);
  let bestScore = 0;
  for (const tVariant of targetVariants) {
    bestScore = Math.max(bestScore, scoreSinglePair(tVariant, normalizedRec, homophones));
    const tTokens = tVariant.split(" ").filter(Boolean);
    if (recTokens.length > tTokens.length && recTokens.length <= tTokens.length + 3) {
      for (let i = 0; i <= recTokens.length - tTokens.length; i++) {
        const windowStr = recTokens.slice(i, i + tTokens.length).join(" ");
        const winScore = scoreSinglePair(tVariant, windowStr, homophones);
        bestScore = Math.max(bestScore, winScore);
      }
    }
  }
  return {
    score: bestScore,
    isAccurate: bestScore >= 75,
    cleanTarget,
    cleanRecognized
  };
}

// functions/api/routes/speech.ts
var speechRouter = new Hono3();
speechRouter.get("/tts", async (c) => {
  const text = c.req.query("text");
  const accent = c.req.query("accent") || "us";
  if (!text) {
    return c.text("Text required", 400);
  }
  const voiceType = accent === "uk" ? "1" : "2";
  const upstreamUrl = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${voiceType}`;
  try {
    const upstreamResp = await fetch(upstreamUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      }
    });
    if (!upstreamResp.ok) {
      return c.text("Audio fetch failed", 502);
    }
    const audioBytes = await upstreamResp.arrayBuffer();
    return new Response(audioBytes, {
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=2592000, immutable",
        // 30天强缓存
        "Access-Control-Allow-Origin": "*"
      }
    });
  } catch {
    return c.text("Audio proxy error", 500);
  }
});
var WHISPER_TIMEOUT_MS = 5500;
function decodeBase64ToBytes(audioBase64) {
  const binaryString = atob(audioBase64);
  const bytes = new Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}
async function runEnglishWhisperWithTimeout(ai, audioBase64, timeoutMs = WHISPER_TIMEOUT_MS) {
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve("TIMEOUT"), timeoutMs);
  });
  const runModel = async () => {
    try {
      return await ai.run("@cf/openai/whisper-large-v3-turbo", {
        audio: audioBase64,
        language: "en",
        task: "transcribe",
        vad_filter: false,
        condition_on_previous_text: false
      });
    } catch {
      const bytes = decodeBase64ToBytes(audioBase64);
      return await ai.run("@cf/openai/whisper-tiny-en", { audio: bytes });
    }
  };
  try {
    const raced = await Promise.race([runModel(), timeoutPromise]);
    if (raced === "TIMEOUT") {
      return { executed: false, timedOut: true, text: "" };
    }
    const text = typeof raced?.text === "string" ? raced.text.trim() : "";
    return { executed: true, timedOut: false, text };
  } catch {
    return { executed: false, timedOut: false, text: "" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
speechRouter.post("/evaluate", authMiddleware, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { targetText, recognizedTextFallback, audioBase64, homophones } = body;
  if (!targetText || typeof targetText !== "string") {
    return c.json({ error: "BAD_REQUEST", message: "targetText is required" }, 400);
  }
  const validHomophones = Array.isArray(homophones) ? homophones.filter((h) => typeof h === "string") : [];
  let rawRecognized = "";
  let whisperExecuted = false;
  let whisperTimedOut = false;
  if (audioBase64 && typeof audioBase64 === "string" && c.env.AI && typeof c.env.AI.run === "function") {
    const whisperRes = await runEnglishWhisperWithTimeout(c.env.AI, audioBase64);
    whisperExecuted = whisperRes.executed;
    whisperTimedOut = whisperRes.timedOut;
    rawRecognized = whisperRes.text;
  }
  if (!whisperExecuted && typeof recognizedTextFallback === "string") {
    rawRecognized = recognizedTextFallback.trim();
  }
  const recognized = extractEnglishSpeechText(rawRecognized);
  if (!recognized) {
    return c.json({
      recognizedText: "",
      score: 0,
      isAccurate: false,
      timedOut: whisperTimedOut,
      feedback: whisperTimedOut ? "\u4E91\u7AEF Whisper \u670D\u52A1\u54CD\u5E94\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u6216\u5F00\u542F\u53F3\u4E0A\u89D2\u300C\u9759\u97F3\u6A21\u5F0F\u300D\u7EE7\u7EED\u5B66\u4E60" : rawRecognized ? "\u672A\u68C0\u6D4B\u5230\u6E05\u6670\u82F1\u6587\u53D1\u97F3\uFF08\u5DF2\u5FFD\u7565\u975E\u82F1\u6587\u5E72\u6270\uFF09\uFF0C\u8BF7\u7528\u82F1\u8BED\u6E05\u6670\u6717\u8BFB\u76EE\u6807\u8BCD\u6761" : "\u672A\u68C0\u6D4B\u5230\u6E05\u6670\u82F1\u6587\u8BED\u97F3\uFF0C\u8BF7\u9760\u8FD1\u9EA6\u514B\u98CE\u6E05\u6670\u6717\u8BFB\u540E\u518D\u8BD5"
    });
  }
  const result = evaluatePronunciationSimilarity(targetText, recognized, validHomophones);
  return c.json({
    recognizedText: recognized,
    score: result.score,
    isAccurate: result.isAccurate,
    timedOut: false,
    feedback: result.isAccurate ? "\u53D1\u97F3\u975E\u5E38\u6807\u51C6\uFF01" : "\u8BFB\u97F3\u4E0E\u76EE\u6807\u7565\u6709\u504F\u5DEE\uFF0C\u8BF7\u91CD\u542C\u6807\u51C6\u97F3\u5BF9\u6BD4\u540E\u518D\u8BD5"
  });
});

// functions/api/[[route]].ts
var app = new Hono3().basePath("/api");
app.use("*", async (c, next) => {
  await next();
  c.res.headers.set("Access-Control-Allow-Origin", "*");
  c.res.headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  c.res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
});
app.options("*", (c) => c.body(null, 204));
app.route("/auth", authRouter);
app.route("/admin", adminRouter);
app.route("/words", wordsRouter);
app.route("/sync", syncRouter);
app.route("/speech", speechRouter);
var onRequest = handle(app);
var route_default = app;

// src/workerEntry.ts
import { ASSETS } from "./static_assets.js";
var workerEntry_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith("/api")) {
      return route_default.fetch(request, env, ctx);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "86400"
        }
      });
    }
    const normalizedPath = "/" + pathname.replace(/^\/(?:static\/)?/, "");
    const assetMap = ASSETS || {};
    let asset = assetMap[pathname] || assetMap[normalizedPath];
    if (!asset && pathname.endsWith("/")) {
      asset = assetMap[pathname + "index.html"];
    }
    if (!asset && !pathname.slice(1).includes(".")) {
      asset = assetMap["/index.html"] || assetMap["/"];
    }
    if (asset) {
      let cacheControl = "public, max-age=3600";
      if (pathname === "/" || pathname.endsWith(".html") || pathname.endsWith("sw.js")) {
        cacheControl = "no-cache, no-store, must-revalidate";
      } else if (pathname.startsWith("/assets/")) {
        cacheControl = "public, max-age=31536000, immutable";
      }
      if (asset.base64) {
        const binary = Uint8Array.from(atob(asset.base64), (c) => c.charCodeAt(0));
        return new Response(binary, {
          headers: {
            "Content-Type": asset.contentType,
            "Cache-Control": cacheControl,
            "Access-Control-Allow-Origin": "*"
          }
        });
      }
      return new Response(asset.content, {
        headers: {
          "Content-Type": asset.contentType,
          "Cache-Control": cacheControl,
          "Access-Control-Allow-Origin": "*"
        }
      });
    }
    const fallback = assetMap["/index.html"] || assetMap["/"];
    if (fallback) {
      return new Response(fallback.content, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache, no-store, must-revalidate"
        }
      });
    }
    return new Response("404 Not Found", { status: 404 });
  }
};
export {
  workerEntry_default as default
};
