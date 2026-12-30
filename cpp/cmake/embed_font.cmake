# Runs Dear ImGui's binary_to_compressed_c, which writes a header to its standard output.
execute_process(COMMAND ${TOOL} ${FONT} SoupyFont OUTPUT_FILE ${OUT} RESULT_VARIABLE failed)
if(failed)
    message(FATAL_ERROR "The font wasn't embedded: ${failed}")
endif()
