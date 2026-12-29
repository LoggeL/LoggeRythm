#extension GL_KHR_cooperative_matrix : require
#extension GL_KHR_memory_scope_semantics : require
#extension GL_EXT_shader_explicit_arithmetic_types_float16 : require
#extension GL_EXT_shader_16bit_storage : require
#extension GL_KHR_shader_subgroup_basic : require
#extension GL_KHR_shader_subgroup_shuffle : require
#extension GL_KHR_shader_subgroup_shuffle_relative : require
#extension GL_KHR_shader_subgroup_arithmetic : require
#extension GL_EXT_control_flow_attributes : require
#define A coopmat<float16_t,gl_ScopeSubgroup,16,16,gl_MatrixUseA>
#define B coopmat<float16_t,gl_ScopeSubgroup,16,16,gl_MatrixUseB>
#define C coopmat<float,gl_ScopeSubgroup,16,16,gl_MatrixUseAccumulator>
#define ROW gl_CooperativeMatrixLayoutRowMajor
#define COL gl_CooperativeMatrixLayoutColumnMajor

// Every dense activation tile stores 16x16 halfs in 32 uvec4s. In Wave32
// lane r and lane r+16 each hold eight of the values for column r. The
// native probe verifies this register mapping before any audio is served.
#define EACH [[unroll]] for
