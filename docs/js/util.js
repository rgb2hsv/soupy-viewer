// What everything here uses. The page's scripts share one scope, and load in the order index.html has them.
"use strict";

const $ = id => document.getElementById(id);
let canvas = $("canvas");
const mb = bytes => `${(bytes / 2 ** 20).toFixed(2)} MB`;
// The shaders, by name: the files in shaders/ fill it in.
const Shaders = {};
// Whether the page has its layout for phones, as in css/soupy.css.
const PhoneLayout = matchMedia("(max-width: 640px), (max-height: 500px) and (pointer: coarse)");
