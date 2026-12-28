# App logos

The logos of the apps in Settings → Connected apps. They ship with Lgt, so showing them asks no other site.

| File | Taken from | Checked against |
| --- | --- | --- |
| `gmail.svg` | `gmail-2026` in [@thesvg/static](https://www.npmjs.com/package/@thesvg/static) 4.1.10 | The icon on [Google's Gmail page](https://workspace.google.com/products/gmail/): every pixel the same |
| `google-drive.svg` | `google-drive-2026` in @thesvg/static 4.1.10 | The icon on [Google's Drive page](https://workspace.google.com/products/drive/): every pixel the same |
| `outlook.svg` | `microsoft-outlook` in @thesvg/static 4.1.10 | The icon on [Microsoft's OneDrive page](https://www.microsoft.com/en-us/microsoft-365/onedrive/online-cloud-storage), by eye and by overlaying a close-up: the same shape and colours |
| `onedrive.svg` | `microsoft-onedrive` from [selfh.st/icons](https://github.com/selfhst/icons), through [@iconify-json/selfhst](https://www.npmjs.com/package/@iconify-json/selfhst) 1.2.43 | The icon on the same Microsoft page, the same way |

Retrieved 2026-12-26. The first two are Google's icons from its May 2026 redesign, the last two Microsoft's from October 2025. @thesvg/static also has a OneDrive logo, but it is about 8% too flat.

- The files hold only shapes and gradients: no scripts, links or outside references. Check a new one the same way.
- They are unchanged, apart from the `<svg>` element around `onedrive.svg`, which Iconify's format leaves out.
- @thesvg/static is under the MIT license in `LICENSE.thesvg`. selfh.st/icons is under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- The logos are trademarks of Google and Microsoft and stand here only for their own apps. Keep the original artwork, proportions and colours.
