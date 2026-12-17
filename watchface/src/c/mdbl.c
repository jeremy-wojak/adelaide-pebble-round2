#include <pebble.h>

int main(void) {
  Window *w = window_create();
  window_stack_push(w, true);

#ifdef PBL_DEBUG
  ModdableCreationRecord cr = {
    .recordSize = sizeof(cr),
    .stack = 6144,
    .slot = 32768,
    .chunk = 24576,
    .flags = kModdableCreationFlagDebug,
  };
#else
  ModdableCreationRecord cr = {
    .recordSize = sizeof(cr),
    .stack = 6144,
    .slot = 32768,
    .chunk = 24576,
  };
#endif
  moddable_createMachine(&cr);

  window_destroy(w);
}
