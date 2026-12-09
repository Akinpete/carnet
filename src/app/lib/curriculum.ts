import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "./api.ts";

export const curriculumKey = ["curriculum"] as const;

/** The grammar stage, its gate, and examples from the learner's own verbs. */
export function useCurriculum() {
  return useQuery({ queryKey: curriculumKey, queryFn: () => unwrap(api.curriculum.$get()), staleTime: 60 * 1000 });
}
